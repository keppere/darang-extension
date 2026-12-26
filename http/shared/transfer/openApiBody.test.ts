import { describe, expect, it } from 'vitest';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import { readOpenApiBody, readOpenApiBodyWithHeader } from './openApiBody';
import { MAX_BODY_BYTES } from './openApiJson';
import { createDocBodyBudget, createSchemaCache, MAX_DOC_BODY_BYTES } from './openApiLimits';
import { createRefResolver } from './openApiRefs';

describe('readOpenApiBody', () => {
  it('prefers JSON over form, multipart, text, and file media types', () => {
    const resolver = createRefResolver({});
    let id = 1;
    const makeId = (p: string): string => `${p}_${id++}`;
    const cache = createSchemaCache();
    const budget = createDocBodyBudget();

    const preferJson = readOpenApiBody(
      {
        content: {
          'text/plain': { example: 'hi' },
          'application/x-www-form-urlencoded': { example: { a: '1' } },
          'application/vnd.api+json': { example: { ok: true } }
        }
      },
      resolver,
      makeId,
      cache,
      budget
    );
    expect(preferJson).toEqual({ kind: 'json', text: '{\n  "ok": true\n}' });

    const preferForm = readOpenApiBody(
      {
        content: {
          'multipart/form-data': {
            schema: { type: 'object', properties: { f: { type: 'string' } } }
          },
          'application/x-www-form-urlencoded': {
            schema: {
              type: 'object',
              properties: {
                id: { type: 'string', readOnly: true },
                email: { type: 'string', format: 'email' }
              }
            }
          }
        }
      },
      resolver,
      makeId,
      cache,
      budget
    );
    expect(preferForm).toEqual({
      kind: 'form',
      fields: [{ id: expect.any(String), name: 'email', value: 'user@example.com' }]
    });
  });

  it('maps multipart binary fields to file parts with empty paths, text/XML only from examples, and binary to file', () => {
    const resolver = createRefResolver({
      components: {
        examples: {
          XmlSample: { value: '<order id="1"/>' }
        }
      }
    });
    let id = 1;
    const makeId = (p: string): string => `${p}_${id++}`;
    const cache = createSchemaCache();
    const budget = createDocBodyBudget();

    const multipart = readOpenApiBody(
      {
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              properties: {
                title: { type: 'string', example: 'Report' },
                file: { type: 'string', format: 'binary' },
                doc: { type: 'string', contentMediaType: 'application/pdf' },
                encoded: { type: 'string', contentEncoding: 'base64' }
              }
            },
            encoding: {
              file: { contentType: 'image/png' }
            }
          }
        }
      },
      resolver,
      makeId,
      cache,
      budget
    );
    expect(multipart).toEqual({
      kind: 'multipart',
      parts: [
        { kind: 'text', id: expect.any(String), name: 'title', value: 'Report' },
        { kind: 'file', id: expect.any(String), name: 'file', path: '', contentType: 'image/png' },
        {
          kind: 'file',
          id: expect.any(String),
          name: 'doc',
          path: '',
          contentType: 'application/pdf'
        },
        { kind: 'file', id: expect.any(String), name: 'encoded', path: '' }
      ]
    });

    const xmlWithExample = readOpenApiBody(
      {
        content: {
          'application/xml': {
            examples: { sample: { $ref: '#/components/examples/XmlSample' } }
          }
        }
      },
      resolver,
      makeId,
      cache,
      budget
    );
    expect(xmlWithExample).toEqual({
      kind: 'text',
      text: '<order id="1"/>',
      contentType: 'application/xml'
    });

    const xmlWithoutExample = readOpenApiBody(
      {
        content: {
          'application/xml': { schema: { type: 'object', properties: { a: { type: 'string' } } } }
        }
      },
      resolver,
      makeId,
      cache,
      budget
    );
    expect(xmlWithoutExample).toEqual({ kind: 'text', text: '', contentType: 'application/xml' });

    const binary = readOpenApiBody(
      { content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
      resolver,
      makeId,
      cache,
      budget
    );
    expect(binary).toEqual({ kind: 'file', path: '', contentType: 'application/octet-stream' });
  });

  it('uses JSON string examples as JSON objects/arrays unless the schema type is string, and enforces doc budget', () => {
    const resolver = createRefResolver({});
    const makeId = (p: string): string => p;

    const parsedObj = readOpenApiBodyWithHeader(
      {
        content: {
          'application/merge-patch+json': {
            example: '{"a": 1, "version": 1.10, "msg": "{{keep}}"}'
          }
        }
      },
      resolver,
      makeId
    );
    expect(parsedObj?.contentTypeHeader).toBe('application/merge-patch+json');
    expect(parsedObj?.body).toEqual({
      kind: 'json',
      text: '{\n  "a": 1,\n  "version": 1.10,\n  "msg": "\\u007b{keep}}"\n}'
    });

    const parsedArr = readOpenApiBody(
      { content: { 'application/json': { example: '[1, 2]' } } },
      resolver,
      makeId
    );
    expect(parsedArr).toEqual({ kind: 'json', text: '[\n  1,\n  2\n]' });

    const stringSchema = readOpenApiBody(
      {
        content: {
          'application/json': {
            schema: { type: 'string' },
            example: '{"a": 1}'
          }
        }
      },
      resolver,
      makeId
    );
    expect(stringSchema).toEqual({ kind: 'json', text: '"{\\"a\\": 1}"' });

    const budget = createDocBodyBudget();
    budget.bytes = MAX_DOC_BODY_BYTES;
    const emptyBody = readOpenApiBody(
      { content: { 'application/json': { example: { ok: true } } } },
      resolver,
      makeId,
      createSchemaCache(),
      budget
    );
    expect(emptyBody).toEqual({ kind: 'json', text: '{}' });
    expect(budget.bodiesLeftEmpty).toBe(1);
  });

  it('rejects malformed media types containing braces, clears password text bodies, and truncates text bodies in UTF-8 bytes before neutralizing', () => {
    const resolver = createRefResolver({});
    const makeId = (p: string): string => p;

    expect(
      readOpenApiBodyWithHeader(
        {
          content: {
            'application/{{secret}}+json': { example: { a: 1 } },
            'text/{{token}}': { example: 'hi' }
          }
        },
        resolver,
        makeId
      )
    ).toBeUndefined();

    expect(
      readOpenApiBody(
        {
          content: {
            'text/plain': {
              schema: { type: 'string', format: 'password', example: 'hunter2' },
              example: 'hunter2'
            }
          }
        },
        resolver,
        makeId
      )
    ).toEqual({ kind: 'text', text: '', contentType: 'text/plain' });

    const hugeBracedText = readOpenApiBody(
      {
        content: {
          'text/plain': { example: '😀'.repeat(100_000) + '{{'.repeat(100_000) }
        }
      },
      resolver,
      makeId
    );
    expect(hugeBracedText?.kind).toBe('text');
    if (hugeBracedText?.kind === 'text') {
      expect(utf8ByteLength(hugeBracedText.text)).toBeLessThanOrEqual(MAX_BODY_BYTES);
      expect(hugeBracedText.text.includes('{{')).toBe(false);
    }
  });
});
