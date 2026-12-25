import { describe, expect, it } from 'vitest';
import type { PathVarState } from './collectionJsonUrl';
import {
  buildOpenApiPathUrl,
  mergeOpenApiParameters,
  readOpenApiParameters
} from './openApiParams';
import { createRefResolver } from './openApiRefs';

describe('openApiParams', () => {
  it('merges path and operation parameters, handles query styles, ignores forbidden headers, and counts cookies', () => {
    const root: Record<string, unknown> = {
      components: {
        parameters: {
          Limit: { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
        }
      }
    };
    const resolver = createRefResolver(root);
    let n = 1;
    const makeId = (p: string): string => `${p}_${n++}`;

    const merged = mergeOpenApiParameters(
      [
        { $ref: '#/components/parameters/Limit' },
        { name: 'X-Trace', in: 'header', schema: { type: 'string', example: 'path-val' } }
      ],
      [
        { name: 'limit', in: 'query', required: true, example: 50 },
        { name: 'tags', in: 'query', style: 'form', explode: true, example: ['a', 'b'] },
        { name: 'csv', in: 'query', style: 'form', explode: false, example: ['a', 'b'] },
        { name: 'sp', in: 'query', style: 'spaceDelimited', example: ['a', 'b'] },
        { name: 'pp', in: 'query', style: 'pipeDelimited', example: ['a', 'b'] },
        {
          name: 'filter',
          in: 'query',
          required: true,
          style: 'deepObject',
          example: { role: 'admin', active: true }
        },
        { name: 'x-trace', in: 'header', required: true, example: 'op-val' },
        { name: 'Accept', in: 'header', required: true, example: 'application/json' },
        { name: 'Content-Type', in: 'header', required: true, example: 'application/json' },
        { name: 'Authorization', in: 'header', required: true, example: 'Bearer xyz' },
        { name: 'session', in: 'cookie', example: 'abc' }
      ],
      resolver
    );

    const parsed = readOpenApiParameters(merged, resolver, makeId);
    expect(parsed.cookieCount).toBe(1);
    expect(parsed.headerFields).toEqual([
      { id: expect.any(String), name: 'x-trace', value: 'op-val' }
    ]);
    expect(
      parsed.queryFields.map(f => ({ name: f.name, value: f.value, enabled: f.enabled }))
    ).toEqual([
      { name: 'limit', value: '50', enabled: undefined },
      { name: 'tags', value: 'a', enabled: false },
      { name: 'tags', value: 'b', enabled: false },
      { name: 'csv', value: 'a,b', enabled: false },
      { name: 'sp', value: 'a b', enabled: false },
      { name: 'pp', value: 'a|b', enabled: false },
      { name: 'filter[role]', value: 'admin', enabled: undefined },
      { name: 'filter[active]', value: 'true', enabled: undefined }
    ]);
  });

  it('allocates separate path variables when examples differ and neutralizes literal braces', () => {
    const state: PathVarState = {
      usedVarNames: new Set(['baseUrl']),
      collectionVarValues: new Map(),
      pathVarFirst: new Map(),
      pathVarByValue: new Map(),
      pathVarNextSuffix: new Map(),
      pathVars: new Map()
    };

    const u1 = buildOpenApiPathUrl(
      '{{baseUrl}}',
      '/users/{id}',
      new Map([['id', { value: 'u-1' }]]),
      state
    );
    const u2 = buildOpenApiPathUrl(
      '{{baseUrl}}',
      '/orders/{id}',
      new Map([['id', { value: 'o-9' }]]),
      state
    );
    const u3 = buildOpenApiPathUrl(
      '{{baseUrl}}',
      '/users/{id}/profile/{{raw}}',
      new Map([['id', { value: 'u-1' }]]),
      state
    );

    expect(u1).toBe('{{baseUrl}}/users/{{id}}');
    expect(u2).toBe('{{baseUrl}}/orders/{{id_2}}');
    expect(u3).toBe('{{baseUrl}}/users/{{id}}/profile/%7B%7Braw%7D%7D');
    expect(state.pathVars.get('id')?.value).toBe('u-1');
    expect(state.pathVars.get('id_2')?.value).toBe('o-9');
  });

  it('ends recursive and deeply nested parameter schemas without overflowing and merges deepObject allOf', () => {
    const deep: Record<string, unknown> = { type: 'string', example: 'leaf' };
    let nested: Record<string, unknown> = deep;
    for (let i = 0; i < 20; i++) nested = { type: 'array', items: nested };

    const root: Record<string, unknown> = {
      components: {
        schemas: {
          LoopArray: { type: 'array', items: { $ref: '#/components/schemas/LoopArray' } },
          MutA: { type: 'array', items: { $ref: '#/components/schemas/MutB' } },
          MutB: { type: 'array', items: { $ref: '#/components/schemas/MutA' } },
          FilterBase: {
            type: 'object',
            properties: { role: { type: 'string', example: 'admin' } }
          }
        }
      }
    };
    const resolver = createRefResolver(root);
    let n = 1;
    const parsed = readOpenApiParameters(
      [
        { name: 'loop', in: 'query', schema: { $ref: '#/components/schemas/LoopArray' } },
        { name: 'mut', in: 'query', schema: { $ref: '#/components/schemas/MutA' } },
        { name: 'deep', in: 'query', schema: nested },
        {
          name: 'filter',
          in: 'query',
          style: 'deepObject',
          schema: {
            allOf: [
              { $ref: '#/components/schemas/FilterBase' },
              { type: 'object', properties: { active: { type: 'boolean', default: true } } }
            ]
          }
        }
      ],
      resolver,
      p => `${p}_${n++}`
    );
    expect(parsed.queryFields.map(f => ({ name: f.name, value: f.value }))).toEqual([
      { name: 'loop', value: '' },
      { name: 'mut', value: '' },
      { name: 'deep', value: '' },
      { name: 'filter[role]', value: 'admin' },
      { name: 'filter[active]', value: 'true' }
    ]);
  });

  it('handles nullable oneOf/anyOf, unsafe allOf keys, header trimming, path explode, ignored header counting, and array slicing', () => {
    const resolver = createRefResolver({});
    const merged = mergeOpenApiParameters(
      [{ name: 'X-Custom', in: 'header', example: 'old' }],
      [{ name: 'x-custom ', in: 'header', example: 'new' }],
      resolver
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].example).toBe('new');

    const unsafeBranch = JSON.parse('{"__proto__":{"isAdmin":true},"ok":"yes"}') as Record<
      string,
      unknown
    >;
    const parsed = readOpenApiParameters(
      [
        { name: 'Accept', in: 'header', example: 'application/json' },
        {
          name: 'status',
          in: 'query',
          schema: { anyOf: [{ type: 'null' }, { type: 'string', example: 'active' }] }
        },
        {
          name: 'filter',
          in: 'query',
          style: 'deepObject',
          schema: { allOf: [{ example: unsafeBranch }] }
        },
        {
          name: 'tags',
          in: 'query',
          required: true,
          style: 'form',
          explode: true,
          example: ['a', 'b', 'c', 'd']
        },
        {
          name: 'opts',
          in: 'path',
          required: true,
          explode: true,
          example: { role: 'admin', active: true }
        }
      ],
      resolver,
      p => p,
      3
    );
    expect(parsed.pathParams.get('opts')?.value).toBe('role=admin,active=true');
    expect(parsed.queryFields.map(f => ({ name: f.name, value: f.value }))).toEqual([
      { name: 'status', value: 'active' },
      { name: 'filter[ok]', value: 'yes' },
      { name: 'tags', value: 'a' }
    ]);
    expect(parsed.skippedCount).toBe(3);
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();

    // Shared-object DAG of empty `{}` leaves must stop via visit budget in flattenDeepObject.
    let node: Record<string, unknown> = {};
    for (let lvl = 0; lvl < 5; lvl++) {
      node = Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`k${k}`, node]));
    }
    const t0 = performance.now();
    const dagRes = readOpenApiParameters(
      [{ name: 'f', in: 'query', style: 'deepObject', example: node }],
      resolver,
      p => p
    );
    expect(performance.now() - t0).toBeLessThan(200);
    expect(dagRes.queryFields).toHaveLength(1);
  });
});
