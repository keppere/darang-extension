import { describe, expect, it } from 'vitest';
import { buildFormBody, buildMultipartBody } from './openApiFormBody';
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
});
