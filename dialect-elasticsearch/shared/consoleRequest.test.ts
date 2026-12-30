import { describe, expect, it } from 'vitest';
import {
  consoleBlockAtLine,
  consoleTokens,
  jsonLines,
  parseConsoleRequest,
  parseConsoleRequestLine,
  splitConsoleBlocks,
  takesJsonLines,
  withQueryParameter
} from './consoleRequest';

describe('a request line', () => {
  it.each([
    ['GET /idx/_search', 'GET', 'idx/_search', undefined],
    ['get idx/_search', 'GET', 'idx/_search', undefined],
    ['\tPOST \t /idx/_close', 'POST', 'idx/_close', undefined],
    ['POST ///idx/_close///', 'POST', 'idx/_close', undefined],
    ['GET /', 'GET', '', undefined],
    ['GET /idx/_search#note', 'GET', 'idx/_search', undefined],
    ['POST /idx/_doc/1?op_type=create#note', 'POST', 'idx/_doc/1', 'op_type=create'],
    ['DELETE /*', 'DELETE', '*', undefined],
    [
      'POST /idx/_delete_by_query?conflicts=proceed',
      'POST',
      'idx/_delete_by_query',
      'conflicts=proceed'
    ],
    // keppere/darang#625 ES-22: the slash hid the endpoint from the check.
    [
      'POST /idx/_delete_by_query/?conflicts=proceed',
      'POST',
      'idx/_delete_by_query',
      'conflicts=proceed'
    ],
    ['GET /idx/_search?q=a?b/', 'GET', 'idx/_search', 'q=a?b/'],
    ['GET /idx/_search?', 'GET', 'idx/_search', undefined],
    ['GET /idx/_search # mine', 'GET', 'idx/_search', undefined],
    ['GET /idx/_search?size=1 // mine', 'GET', 'idx/_search', 'size=1'],
    ['GET /idx/_search /* mine */', 'GET', 'idx/_search', undefined]
  ])('%s', (line, method, path, querystring) => {
    expect(parseConsoleRequestLine(line)).toEqual({ method, path, querystring });
  });

  it.each(['GET /idx/_search trailing junk', 'GETidx', 'GET', '{', '# GET /idx', 'GET # idx'])(
    '%s is none',
    line => {
      expect(parseConsoleRequestLine(line)).toBeNull();
    }
  );
});

describe('parseConsoleRequest', () => {
  it('reads the request under its comments', () => {
    const text = '# one\n\n/* DELETE /a\nDELETE /b */\nPUT /idx/_doc/1?refresh=true\n{"a":1.10}\n';
    const request = parseConsoleRequest(text);
    expect(request).toMatchObject({
      method: 'PUT',
      path: 'idx/_doc/1',
      querystring: 'refresh=true',
      body: '\n{"a":1.10}\n'
    });
    expect(text.slice(request.bodyStart)).toBe('\n{"a":1.10}\n');
  });

  it('has no method for a body on its own', () => {
    expect(parseConsoleRequest('// all\n{"size":1}')).toEqual({
      body: '      \n{"size":1}',
      lineStart: 0,
      bodyStart: 0
    });
  });

  it('drops comments but not what looks like one in a string (ES-20)', () => {
    const { body } = parseConsoleRequest(
      'GET /_search\n{ // a "b"\n "u": "http://x/*y*/#z", # c\n /* d\n */ "e": "\\"//" }'
    );
    expect(JSON.parse(body)).toEqual({ u: 'http://x/*y*/#z', e: '"//' });
  });

  it('reads a triple quoted string as it is written (ES-20)', () => {
    const { body } = parseConsoleRequest(
      'POST /idx/_update/1\n{"script":"""\nGET /not/a/request\nif (a == "b") { /* c */ } \\d\n"""}'
    );
    expect(JSON.parse(body)).toEqual({
      script: '\nGET /not/a/request\nif (a == "b") { /* c */ } \\d\n'
    });
  });

  it('leaves a second request in the body, which is no JSON then', () => {
    const { method, body } = parseConsoleRequest('GET /a/_search\n{}\nDELETE /a');
    expect(method).toBe('GET');
    expect(() => JSON.parse(body)).toThrow();
  });
});

describe('consoleTokens', () => {
  it.each([
    'GET /a\r\n{"a":"""b',
    '{"a": \'x\' / 3}',
    '/* open\nDELETE /a',
    '  GET /a\n "b\n#',
    ''
  ])('keeps every character of %j', text => {
    expect(
      consoleTokens(text)
        .map(token => token.text)
        .join('')
    ).toBe(text);
  });
});

describe('splitConsoleBlocks', () => {
  const raws = (text: string) => splitConsoleBlocks(text).map(block => block.raw);

  it('gives each request with its lines', () => {
    expect(
      splitConsoleBlocks('GET /a/_search\n{\n}\n\nGET /_cat/nodes?v\n\nPOST /b/_search\n{}')
    ).toEqual([
      { raw: 'GET /a/_search\n{\n}', startLine: 1, endLine: 3 },
      { raw: 'GET /_cat/nodes?v', startLine: 4, endLine: 5 },
      { raw: 'POST /b/_search\n{}', startLine: 6, endLine: 8 }
    ]);
  });

  it('does not cut through a comment that begins behind the body', () => {
    expect(raws('GET /a\n{} /* one\ntwo */\nGET /b')).toEqual([
      'GET /a\n{} /* one\ntwo */',
      'GET /b'
    ]);
  });

  it('gives a comment to the request below it', () => {
    expect(
      raws('# top\nGET /a/_search\n{ "size": 1 }\n\n# next\nGET /b/_search\n{ "size": 2 }')
    ).toEqual(['# top\nGET /a/_search\n{ "size": 1 }', '# next\nGET /b/_search\n{ "size": 2 }']);
  });

  it('never makes a request of a line in a comment or a triple quoted string', () => {
    expect(raws('/*\nDELETE /a\n*/\nGET /b')).toEqual(['/*\nDELETE /a\n*/\nGET /b']);
    expect(raws('POST /a/_update/1\n{"s":"""\nDELETE /a\n"""}\nGET /b')).toEqual([
      'POST /a/_update/1\n{"s":"""\nDELETE /a\n"""}',
      'GET /b'
    ]);
  });

  it('does not start a request at a line with more on it, and has none in blanks and comments', () => {
    expect(raws('GET /a/_search\n{}\n\nGET /a/_search trailing junk\n{}')).toHaveLength(1);
    expect(raws(' \n# only this\n')).toEqual([]);
  });

  it('finds the request at the cursor', () => {
    const text = 'GET /a\n{\n}\n\nGET /b\n\n';
    expect(consoleBlockAtLine(text, 2)).toEqual({ text: 'GET /a\n{\n}', startLine: 1, endLine: 3 });
    expect(consoleBlockAtLine(text, 5).text).toBe('GET /b');
    expect(consoleBlockAtLine(text, 7).text).toBe('GET /b');
    expect(consoleBlockAtLine('  ', 1)).toEqual({ text: '' });
  });
});

describe('bodies of JSON lines', () => {
  it.each(['_bulk', 'idx/_bulk', '_msearch', 'idx/_msearch', '_msearch/template', 'idx/_BULK'])(
    '%s takes them',
    path => expect(takesJsonLines(path)).toBe(true)
  );
  it.each([undefined, '_search', '_bulk/x', 'idx/_doc'])('%s does not', path =>
    expect(takesJsonLines(path)).toBe(false)
  );

  it('ends the last line and keeps the others as typed (ES-15)', () => {
    expect(jsonLines('\n{"index":{}}\r\n{"n": 1.0}\n\n   \n{ "delete" : {}}')).toBe(
      '{"index":{}}\n{"n": 1.0}\n{ "delete" : {}}\n'
    );
  });
});

describe('withQueryParameter', () => {
  it('sets, replaces and removes one, and keeps the rest as typed', () => {
    expect(withQueryParameter(undefined, 'size', '3')).toBe('size=3');
    expect(withQueryParameter('q=n:>1&size=2&pretty', 'size', '3')).toBe('q=n:>1&pretty&size=3');
    expect(withQueryParameter('sort=n:desc', 'sort', undefined)).toBeUndefined();
  });
});
