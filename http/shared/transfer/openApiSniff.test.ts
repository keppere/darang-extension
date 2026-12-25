import { describe, expect, it } from 'vitest';
import { parseTemplate } from '@ext/http/shared/variables';
import {
  checkOpenApiVersion,
  isValidMediaType,
  looksLikeOpenApi,
  neutralizeTemplateBraces,
  neutralizeUrlBraces,
  RawNumber,
  readOpenApiScalar
} from './openApiSniff';

describe('looksLikeOpenApi', () => {
  it('detects JSON and YAML OpenAPI 3.x and Swagger 2.0 documents', () => {
    expect(
      looksLikeOpenApi('{"openapi":"3.0.3","info":{"title":"A","version":"1"},"paths":{}}')
    ).toBe(true);
    expect(looksLikeOpenApi('\uFEFF  {\n  "info": {},\n  "openapi": "3.1.0"\n}')).toBe(true);
    expect(looksLikeOpenApi('{"swagger": "2.0", "paths": {}}')).toBe(true);
    expect(looksLikeOpenApi('openapi: 3.0.3\ninfo:\n  title: Demo\n')).toBe(true);
    expect(
      looksLikeOpenApi('# comment\n%YAML 1.2\n---\ninfo:\n  title: Demo\nopenapi: "3.1.0"\n')
    ).toBe(true);
    expect(looksLikeOpenApi("swagger: '2.0'\npaths: {}\n")).toBe(true);
    expect(looksLikeOpenApi('{ openapi: 3.0.3, paths: {} }')).toBe(true);
  });

  it('rejects collection JSON, cURL, arrays, plain text, and nested openapi keys', () => {
    const collectionWithOpenApiInBody = JSON.stringify({
      info: { name: 'Col', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'Upload spec',
          request: {
            method: 'POST',
            url: 'https://api.example.com/specs',
            body: { mode: 'raw', raw: '{"openapi":"3.0.3"}' }
          }
        }
      ]
    });
    expect(looksLikeOpenApi(collectionWithOpenApiInBody)).toBe(false);
    expect(looksLikeOpenApi('{"name":"Env","values":[]}')).toBe(false);
    expect(looksLikeOpenApi('curl https://api.example.com/users')).toBe(false);
    expect(looksLikeOpenApi('[{"openapi":"3.0.3"}]')).toBe(false);
    expect(looksLikeOpenApi('')).toBe(false);
    expect(looksLikeOpenApi('   \n  ')).toBe(false);
    expect(looksLikeOpenApi('nested:\n  openapi: 3.0.3\n')).toBe(false);
    expect(looksLikeOpenApi('openapi: # comment only\n')).toBe(false);
  });

  it('handles YAML single-quote escapes, flow comments, multi-line openapi value, and openapi past 512 KB', () => {
    expect(looksLikeOpenApi("{'it''s': 1, openapi: '3.0.3'}")).toBe(true);
    expect(looksLikeOpenApi("{'a\\\\': 1, openapi: '3.0.3'}")).toBe(true);
    expect(looksLikeOpenApi("{ # comment\n openapi: '3.0.3' }")).toBe(true);
    expect(looksLikeOpenApi('openapi:\n  "3.0.3"\n')).toBe(true);
    expect(looksLikeOpenApi(`{"pad":"${'x'.repeat(600_000)}","openapi":"3.1.0"}`)).toBe(true);

    expect(isValidMediaType('application/json')).toBe(true);
    expect(isValidMediaType('application/vnd.api+json; charset=utf-8')).toBe(true);
    expect(isValidMediaType('application/{{secret}}+json')).toBe(false);
    expect(isValidMediaType('text/{{token}}')).toBe(false);
    expect(isValidMediaType('not-a-media-type')).toBe(false);
  });
});

describe('checkOpenApiVersion and helpers', () => {
  it('accepts 3.0.x and 3.1.x and rejects Swagger 2.0 and other versions with helpful messages', () => {
    expect(checkOpenApiVersion({ openapi: '3.0.0' })).toBeUndefined();
    expect(checkOpenApiVersion({ openapi: '3.0.4' })).toBeUndefined();
    expect(checkOpenApiVersion({ openapi: '3.1.0' })).toBeUndefined();
    expect(checkOpenApiVersion({ openapi: '3.1.1-rc1' })).toBeUndefined();

    const swaggerErr = checkOpenApiVersion({ swagger: '2.0' });
    expect(swaggerErr).toContain('3.0');
    expect(swaggerErr).toContain('3.1');

    const v4Err = checkOpenApiVersion({ openapi: '4.0.0' });
    expect(v4Err).toContain('3.0');
    expect(v4Err).toContain('3.1');

    const v32Err = checkOpenApiVersion({ openapi: '3.2.0' });
    expect(v32Err).toContain('3.0');

    const missingErr = checkOpenApiVersion({ paths: {} });
    expect(missingErr).toContain('3.0');
  });

  it('neutralizes template braces and preserves RawNumber spellings', () => {
    expect(parseTemplate(neutralizeTemplateBraces('{{apiToken}}'))).toEqual([
      { kind: 'text', text: '{ {apiToken}}' }
    ]);
    expect(parseTemplate(neutralizeTemplateBraces('{{{nested}}}'))).toEqual([
      { kind: 'text', text: '{ { {nested}}}' }
    ]);
    expect(neutralizeUrlBraces('{{x}}')).toBe('%7B%7Bx%7D%7D');
    expect(readOpenApiScalar(new RawNumber('1.10', 1.1))).toBe('1.10');
    expect(readOpenApiScalar(new RawNumber('9007199254740993', 9007199254740992))).toBe(
      '9007199254740993'
    );
  });
});
