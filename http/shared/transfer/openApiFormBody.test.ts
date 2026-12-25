import { describe, expect, it } from 'vitest';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import { buildFormBody, buildMultipartBody } from './openApiFormBody';
import { MAX_BODY_BYTES } from './openApiJson';
import { createDocBodyBudget, createSchemaCache, MAX_DOC_BODY_BYTES } from './openApiLimits';
import { createRefResolver } from './openApiRefs';

describe('openApiFormBody', () => {
  it('handles recursive array schemas in multipart properties without overflowing', () => {
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          LoopArray: {
            type: 'array',
            items: { $ref: '#/components/schemas/LoopArray' }
          },
          DeepA: { type: 'array', items: { $ref: '#/components/schemas/DeepB' } },
          DeepB: { type: 'array', items: { $ref: '#/components/schemas/DeepA' } }
        }
      }
    };
    const resolver = createRefResolver(root);
    let n = 1;
    const makeId = (p: string): string => `${p}_${n++}`;

    const body = buildMultipartBody(
      {
        schema: {
          type: 'object',
          properties: {
            loop: { $ref: '#/components/schemas/LoopArray' },
            mutual: { $ref: '#/components/schemas/DeepA' },
            upload: { type: 'array', items: { type: 'string', format: 'binary' } }
          }
        }
      },
      resolver,
      makeId,
      createSchemaCache(),
      createDocBodyBudget()
    );
    expect(body.kind).toBe('multipart');
    if (body.kind === 'multipart') {
      expect(
        body.parts.map(p => ({ name: p.kind === 'unsupported' ? '' : p.name, kind: p.kind }))
      ).toEqual([
        { name: 'loop', kind: 'text' },
        { name: 'mutual', kind: 'text' },
        { name: 'upload', kind: 'file' }
      ]);
    }
  });

  it('leaves form and multipart bodies empty once the document body budget is exhausted', () => {
    const resolver = createRefResolver({});
    const budget = createDocBodyBudget();
    budget.bytes = MAX_DOC_BODY_BYTES;

    const form = buildFormBody(
      { example: { a: '1' } },
      resolver,
      p => p,
      createSchemaCache(),
      budget
    );
    const multi = buildMultipartBody(
      { example: { a: '1' } },
      resolver,
      p => p,
      createSchemaCache(),
      budget
    );
    expect(form).toEqual({ kind: 'form', fields: [] });
    expect(multi).toEqual({ kind: 'multipart', parts: [] });
    expect(budget.bodiesLeftEmpty).toBe(2);
  });

  it('bounds form text and descriptions, neutralizes braces, drops bad media types, keeps byte format as text, and unwraps single allOf', () => {
    const resolver = createRefResolver({
      components: {
        schemas: {
          RoField: { type: 'string', readOnly: true },
          BinField: { type: 'string', format: 'binary' }
        }
      }
    });
    const budget = createDocBodyBudget();
    const form = buildFormBody(
      {
        schema: {
          type: 'object',
          properties: {
            hidden: { allOf: [{ $ref: '#/components/schemas/RoField' }] },
            pass: { type: 'string', format: 'password', example: 'hunter2' },
            note: {
              type: 'string',
              example: 'x'.repeat(MAX_BODY_BYTES + 1000),
              description: 'Use {{var}}'
            }
          }
        }
      },
      resolver,
      p => p,
      createSchemaCache(),
      budget
    );
    expect(form.kind).toBe('form');
    if (form.kind === 'form') {
      expect(form.fields.map(f => f.name)).toEqual(['pass', 'note']);
      expect(form.fields[0].value).toBe('');
      expect(utf8ByteLength(form.fields[1].value)).toBeLessThanOrEqual(MAX_BODY_BYTES);
      expect(form.fields[1].description).toBe('Use { {var}}');
    }

    const multi = buildMultipartBody(
      {
        schema: {
          type: 'object',
          properties: {
            b64: { type: 'string', format: 'byte', example: 'YWJj' },
            wrappedBin: { allOf: [{ $ref: '#/components/schemas/BinField' }] },
            wrappedRo: { allOf: [{ $ref: '#/components/schemas/RoField' }] },
            badCt: { type: 'string', contentMediaType: 'application/{{secret}}' }
          }
        },
        encoding: {
          b64: { contentType: 'text/{{bad}}' }
        }
      },
      resolver,
      p => p,
      createSchemaCache(),
      createDocBodyBudget()
    );
    expect(multi.kind).toBe('multipart');
    if (multi.kind === 'multipart') {
      expect(
        multi.parts.map(p => ({
          name: p.kind === 'unsupported' ? '' : p.name,
          kind: p.kind,
          contentType: p.kind === 'unsupported' ? undefined : p.contentType
        }))
      ).toEqual([
        { name: 'b64', kind: 'text', contentType: undefined },
        { name: 'wrappedBin', kind: 'file', contentType: undefined },
        { name: 'badCt', kind: 'text', contentType: undefined }
      ]);
    }
  });
});
