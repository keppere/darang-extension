import { describe, expect, it } from 'vitest';
import type { HttpCollection, HttpItem } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, COLLECTION_VERSION } from '@ext/http/shared/collectionDocument';
import { MAX_IMPORT_ITEMS } from './bounds';
import { moveSecrets } from './moveSecrets';
import { MAX_BODY_BYTES } from './openApiJson';
import { readCollectionJson } from './readCollectionJson';
import { readEnvironmentJson } from './readEnvironmentJson';
import { readOpenApi } from './readOpenApi';
import { writeCollectionJson } from './writeCollectionJson';

describe('transfer performance bounds', () => {
  it('imports and exports 20,000 items and allocates 20,000 colliding names under 2 seconds each', () => {
    const manyItems: HttpItem[] = Array.from({ length: MAX_IMPORT_ITEMS }, (_, idx) => ({
      kind: 'request',
      id: `r${idx}`,
      name: `Req ${idx}`,
      request: {
        method: 'GET',
        url: `https://api.example.com/items/${idx}`,
        params: [],
        headers: [],
        auth: { kind: 'inherit' }
      }
    }));
    const bigCollection: HttpCollection = {
      type: COLLECTION_TYPE,
      version: COLLECTION_VERSION,
      variables: [],
      items: manyItems
    };

    const tExport0 = performance.now();
    const exported = writeCollectionJson(bigCollection);
    expect(performance.now() - tExport0).toBeLessThan(2000);

    const tImport0 = performance.now();
    const imported = readCollectionJson(exported.json);
    expect(performance.now() - tImport0).toBeLessThan(2000);
    expect(imported.ok).toBe(true);
    if (imported.ok) expect(imported.collection.items).toHaveLength(MAX_IMPORT_ITEMS);

    const envDoc = JSON.stringify({
      name: 'ManySecrets',
      values: Array.from({ length: MAX_IMPORT_ITEMS }, (_, idx) => ({
        key: 'token',
        value: `val-${idx}`,
        enabled: true,
        type: 'secret'
      }))
    });
    const tEnv0 = performance.now();
    const envRes = readEnvironmentJson(envDoc);
    expect(performance.now() - tEnv0).toBeLessThan(2000);
    expect(envRes.ok).toBe(true);
    if (envRes.ok) expect(envRes.secrets).toHaveLength(MAX_IMPORT_ITEMS);

    const manySecretReqs: HttpCollection = {
      type: COLLECTION_TYPE,
      version: COLLECTION_VERSION,
      variables: [],
      items: Array.from({ length: MAX_IMPORT_ITEMS }, (_, idx) => ({
        kind: 'request',
        id: `s${idx}`,
        name: `S${idx}`,
        request: {
          method: 'GET',
          url: 'https://api.example.com/x',
          params: [],
          headers: [],
          auth: { kind: 'bearer', token: `tok-${idx}` }
        }
      }))
    };
    const tSec0 = performance.now();
    const moved = moveSecrets(manySecretReqs);
    expect(performance.now() - tSec0).toBeLessThan(2000);
    expect(moved.secrets).toHaveLength(MAX_IMPORT_ITEMS);

    const pathVarDoc = JSON.stringify({
      info: { name: 'ManyPathVars', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: Array.from({ length: MAX_IMPORT_ITEMS }, (_, idx) => ({
        name: `P${idx}`,
        request: {
          method: 'GET',
          url: {
            raw: `https://api.example.com/u/:id`,
            protocol: 'https',
            host: ['api', 'example', 'com'],
            path: ['u', ':id'],
            variable: [{ key: 'id', value: `v${idx}` }]
          }
        }
      }))
    });
    const tPath0 = performance.now();
    const pathRes = readCollectionJson(pathVarDoc);
    expect(performance.now() - tPath0).toBeLessThan(2000);
    expect(pathRes.ok).toBe(true);
    if (pathRes.ok) expect(pathRes.collection.variables).toHaveLength(MAX_IMPORT_ITEMS);
  });

  it('imports 5,000 OpenAPI paths with shared $refs and doubling schemas under 2 seconds', () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < 5_000; i++) {
      paths[`/items/${i}/{id}`] = {
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        post: {
          tags: ['Items'],
          summary: `Create ${i}`,
          requestBody: { $ref: '#/components/requestBodies/ItemBody' }
        }
      };
    }
    const bigOpenApi = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Large API', version: '1.0.0' },
      servers: [{ url: 'https://api.example.com/v1' }],
      paths,
      components: {
        parameters: {
          ItemId: {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', example: 'abc' }
          }
        },
        requestBodies: {
          ItemBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Item' }
              }
            }
          }
        },
        schemas: {
          Item: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              count: { type: 'integer' },
              tags: { type: 'array', items: { type: 'string' } }
            }
          }
        }
      }
    });

    const tOpenApi0 = performance.now();
    const openApiRes = readOpenApi(bigOpenApi);
    expect(performance.now() - tOpenApi0).toBeLessThan(2000);
    expect(openApiRes.ok).toBe(true);
    if (openApiRes.ok) {
      const requests = openApiRes.collection.items.filter(item => item.kind === 'request');
      expect(requests).toHaveLength(5_000);
    }

    const doublingSchemas: Record<string, unknown> = {};
    for (let level = 0; level < 30; level++) {
      doublingSchemas[`L${level}`] = {
        type: 'object',
        properties: {
          a: { $ref: `#/components/schemas/L${level + 1}` },
          b: { $ref: `#/components/schemas/L${level + 1}` }
        }
      };
    }
    doublingSchemas.L30 = { type: 'string', example: 'leaf' };

    const doublingSpec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Doubling', version: '1.0.0' },
      paths: {
        '/expand': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/L0' }
                }
              }
            }
          }
        }
      },
      components: { schemas: doublingSchemas }
    });

    const tDouble0 = performance.now();
    const doubleRes = readOpenApi(doublingSpec);
    expect(performance.now() - tDouble0).toBeLessThan(2000);
    expect(doubleRes.ok).toBe(true);
    if (doubleRes.ok) {
      const req = doubleRes.collection.items[0];
      expect(req?.kind).toBe('request');
      if (req?.kind === 'request' && req.request.body?.kind === 'json') {
        const { text } = req.request.body;
        expect(text.length).toBeLessThanOrEqual(MAX_BODY_BYTES);
        expect(() => JSON.parse(text)).not.toThrow();
      }
    }
  });

  it('bounds 20,000 operations with large allOf bodies and 20,000 colliding servers under 3 seconds', () => {
    const bigProps: Record<string, unknown> = {};
    for (let i = 0; i < 3_000; i++) {
      bigProps[`field_${i}`] = { type: 'string', example: `value_${i}` };
    }
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < 20_000; i++) {
      paths[`/op/${i}`] = {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { allOf: [{ $ref: '#/components/schemas/Big' }] }
              }
            }
          }
        }
      };
    }
    const servers = Array.from({ length: 20_000 }, (_, i) => ({
      url: `https://s${i}.example.com`,
      description: 'Cluster'
    }));
    const hugeDoc = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Budget Stress', version: '1.0.0' },
      servers,
      paths,
      components: {
        schemas: {
          Big: { type: 'object', properties: bigProps }
        }
      }
    });

    const t0 = performance.now();
    const res = readOpenApi(hugeDoc);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.collection.items).toHaveLength(20_000);
    expect(res.environments).toHaveLength(50);
    expect(res.notes).toContainEqual({ kind: 'servers-skipped', count: 19_950 });
    const emptyNote = res.notes.find(n => n.kind === 'bodies-left-empty');
    expect(emptyNote?.kind).toBe('bodies-left-empty');
    if (emptyNote?.kind === 'bodies-left-empty') {
      expect(emptyNote.count).toBeGreaterThan(19_000);
    }

    const uncachedPaths: Record<string, unknown> = {};
    for (let i = 0; i < 1_000; i++) {
      uncachedPaths[`/u/${i}`] = {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/Big' },
                    { type: 'object', properties: { [`extra_${i}`]: { type: 'string' } } }
                  ]
                }
              }
            }
          }
        }
      };
    }
    const uncachedDoc = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Uncached AllOf Stress', version: '1.0.0' },
      paths: uncachedPaths,
      components: {
        schemas: {
          Big: { type: 'object', properties: bigProps }
        }
      }
    });

    const t1 = performance.now();
    const uncachedRes = readOpenApi(uncachedDoc);
    expect(performance.now() - t1).toBeLessThan(3000);
    expect(uncachedRes.ok).toBe(true);
    if (uncachedRes.ok) {
      expect(uncachedRes.notes.some(n => n.kind === 'bodies-left-empty')).toBe(true);
    }
  });

  it('keeps thousands of deep parameters from filling a request', () => {
    const properties = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`p${i}`, { type: 'string' }])
    );
    const parameters = Array.from({ length: 2_000 }, (_, i) => ({
      name: `q${i}`,
      in: 'query',
      style: 'deepObject',
      schema: { type: 'object', properties }
    }));
    const paths = { '/only': { parameters, get: {} } };
    const start = performance.now();
    const result = readOpenApi(JSON.stringify({ openapi: '3.0.3', paths }));
    expect(performance.now() - start).toBeLessThan(1000);
    if (!result.ok) throw new Error(result.message);
    const [item] = result.collection.items;
    expect(item.kind === 'request' && item.request.params.length).toBeLessThan(700);
    expect(result.notes).toContainEqual({ kind: 'parameters-skipped', count: 1_995 });
  });
});
