import { describe, it, expect } from 'vitest';
import {
  parseDslBlocks,
  getDslBlockAtLine,
  formatDslText,
  parseDslRequestLine,
  DSL_REQUEST_LINE_REGEX
} from './dslConsole';
import { assessDslRisk, parseRequestLine } from './dslRisk';

describe('dslConsole utils', () => {
  const multiBlockText = `GET /ecommerce_catalog/_search
{
  "query": { "match_all": {} }
}

GET /_cat/nodes?v

POST /ecommerce_catalog/_search
{
  "query": { "term": { "brand": "Apple" } }
}`;

  it('parses multiple blocks with their line ranges', () => {
    const blocks = parseDslBlocks(multiBlockText);
    expect(blocks.length).toBe(3);

    expect(blocks[0].raw).toContain('GET /ecommerce_catalog/_search');
    expect(blocks[0].startLine).toBe(1);

    expect(blocks[1].raw).toBe('GET /_cat/nodes?v');

    expect(blocks[2].raw).toContain('POST /ecommerce_catalog/_search');
    expect(blocks[2].raw).toContain('"brand": "Apple"');
  });

  it('selects correct block at cursor line', () => {
    // Line 2 is inside block 0
    const b1 = getDslBlockAtLine(multiBlockText, 2);
    expect(b1.text).toContain('GET /ecommerce_catalog/_search');

    // Line 6 is block 1
    const b2 = getDslBlockAtLine(multiBlockText, 6);
    expect(b2.text).toBe('GET /_cat/nodes?v');

    // Line 9 is inside block 2
    const b3 = getDslBlockAtLine(multiBlockText, 9);
    expect(b3.text).toContain('POST /ecommerce_catalog/_search');
  });

  it('formats unformatted DSL text while preserving request lines', () => {
    const unformatted = `GET /ecommerce_catalog/_search
{"query":{"match_all":{}},"size":10}

POST /ecommerce_catalog/_search
{"query":{"term":{"category":"Laptops"}}}`;

    const formatted = formatDslText(unformatted);
    expect(formatted).toContain(
      'GET /ecommerce_catalog/_search\n{\n  "query": {\n    "match_all": {}\n  },\n  "size": 10\n}'
    );
    expect(formatted).toContain(
      'POST /ecommerce_catalog/_search\n{\n  "query": {\n    "term": {\n      "category": "Laptops"\n    }\n  }\n}'
    );
  });

  it('attaches a comment between blocks to the block it precedes, not the one before it', () => {
    const text = `GET /idx1/_search
{ "size": 1 }

# Now search index 2
GET /idx2/_search
{ "size": 2 }`;

    const blocks = parseDslBlocks(text);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].raw).toBe('GET /idx1/_search\n{ "size": 1 }');
    expect(blocks[1].raw).toBe('# Now search index 2\nGET /idx2/_search\n{ "size": 2 }');
  });

  it('keeps a leading document comment attached to the first block instead of dropping it', () => {
    const text = `# Header comment
GET /idx/_search
{ "size": 1 }`;

    const blocks = parseDslBlocks(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].raw).toBe('# Header comment\nGET /idx/_search\n{ "size": 1 }');
  });

  describe('parser consistency between block splitting and risk assessment', () => {
    it('agrees on a standard request line (GET /idx/_search)', () => {
      const line = 'GET /idx/_search';
      const parsed = parseDslRequestLine(line);
      expect(parsed).toEqual({
        method: 'GET',
        path: 'idx/_search',
        querystring: undefined
      });

      const riskParsed = parseRequestLine(line);
      expect(riskParsed).toEqual({
        method: 'GET',
        path: 'idx/_search'
      });

      const risk = assessDslRisk(line);
      expect(risk).toEqual({
        risk: 'read',
        method: 'GET',
        path: 'idx/_search'
      });

      const text = `${line}\n{ "query": { "match_all": {} } }`;
      const blocks = parseDslBlocks(text);
      expect(blocks).toHaveLength(1);
      expect(DSL_REQUEST_LINE_REGEX.test(blocks[0].raw.split('\n')[0])).toBe(true);
    });

    it('agrees on a request line with query string (POST /idx/_delete_by_query?conflicts=proceed)', () => {
      const line = 'POST /idx/_delete_by_query?conflicts=proceed';
      const parsed = parseDslRequestLine(line);
      expect(parsed).toEqual({
        method: 'POST',
        path: 'idx/_delete_by_query',
        querystring: 'conflicts=proceed'
      });

      const riskParsed = parseRequestLine(line);
      expect(riskParsed).toEqual({
        method: 'POST',
        path: 'idx/_delete_by_query'
      });

      const risk = assessDslRisk(line);
      expect(risk).toEqual({
        risk: 'destructive',
        method: 'POST',
        path: 'idx/_delete_by_query'
      });

      const text = `${line}\n{ "query": { "match_all": {} } }`;
      const blocks = parseDslBlocks(text);
      expect(blocks).toHaveLength(1);
      expect(DSL_REQUEST_LINE_REGEX.test(blocks[0].raw.split('\n')[0])).toBe(true);
    });

    it('agrees on rejecting trailing junk after the path (GET /idx/_search trailing junk)', () => {
      const lineWithJunk = 'GET /idx/_search trailing junk';

      // Strict regex rejects trailing tokens
      expect(DSL_REQUEST_LINE_REGEX.test(lineWithJunk)).toBe(false);
      expect(parseDslRequestLine(lineWithJunk)).toBeNull();

      // Risk parser treats it as bare JSON body rather than a GET request line
      const fallback = parseRequestLine(lineWithJunk);
      expect(fallback).toEqual({
        method: 'POST',
        path: '_search'
      });

      const risk = assessDslRisk(lineWithJunk);
      expect(risk).toEqual({
        risk: 'read',
        method: 'POST',
        path: '_search'
      });

      // Block parser treats single block as bare content without a valid request line
      const singleBlock = parseDslBlocks(`${lineWithJunk}\n{ "size": 10 }`);
      expect(singleBlock).toHaveLength(1);
      expect(DSL_REQUEST_LINE_REGEX.test(singleBlock[0].raw.split('\n')[0])).toBe(false);

      // In a multi-block file, the line with trailing junk does not start a new request-line block
      const multi = `GET /idx/_search\n{ "size": 1 }\n\nGET /idx/_search trailing junk\n{ "size": 2 }`;
      const blocks = parseDslBlocks(multi);
      // It does not create a second block starting with the invalid request line
      expect(blocks).toHaveLength(1);
    });
  });
});
