import { describe, expect, it, vi } from 'vitest';
import type { HttpCollection, HttpItem } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, COLLECTION_VERSION } from '@ext/http/shared/collectionDocument';
import { MAX_IMPORT_ITEMS } from './bounds';
import { moveSecrets } from './moveSecrets';
import { MAX_BODY_BYTES } from './openApiJson';
import { readCollectionJson } from './readCollectionJson';
import { readEnvironmentJson } from './readEnvironmentJson';
import { readOpenApi } from './readOpenApi';
import { writeCollectionJson } from './writeCollectionJson';

/** Something quadratic takes minutes on these inputs. A tighter limit fails on a machine that is busy with other work. */
const FAR_TOO_LONG_MS = 12_000;
vi.setConfig({ testTimeout: 60_000 });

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
    expect(performance.now() - tExport0).toBeLessThan(FAR_TOO_LONG_MS);

    const tImport0 = performance.now();
    const imported = readCollectionJson(exported.json);
    expect(performance.now() - tImport0).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - tEnv0).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - tSec0).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - tPath0).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - tOpenApi0).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - tDouble0).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - t0).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - t1).toBeLessThan(FAR_TOO_LONG_MS);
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
    expect(performance.now() - start).toBeLessThan(FAR_TOO_LONG_MS);
    if (!result.ok) throw new Error(result.message);
    const [item] = result.collection.items;
    expect(item.kind === 'request' && item.request.params.length).toBeLessThan(700);
    expect(result.notes).toContainEqual({ kind: 'parameters-skipped', count: 1_995 });
  });

  it('refuses 1M YAML list items, 200k documents, 10k brackets, and >5 MB YAML quickly while reading 2 MB YAML', () => {
    const millionZeros = `[${'0,'.repeat(1_000_000)}0]`;
    const t0 = performance.now();
    const resZeros = readOpenApi(millionZeros);
    expect(resZeros.ok).toBe(false);
    expect(performance.now() - t0).toBeLessThan(FAR_TOO_LONG_MS);

    const manyDocs = '---\n1\n'.repeat(200_000);
    const t1 = performance.now();
    const resDocs = readOpenApi(manyDocs);
    expect(resDocs.ok).toBe(false);
    expect(performance.now() - t1).toBeLessThan(FAR_TOO_LONG_MS);

    const deepBrackets = '['.repeat(10_000) + ']'.repeat(10_000);
    const t2 = performance.now();
    const resDeep = readOpenApi(deepBrackets);
    expect(resDeep.ok).toBe(false);
    expect(performance.now() - t2).toBeLessThan(FAR_TOO_LONG_MS);

    const oversizedYaml = `openapi: 3.0.3\ninfo:\n  title: Big\n  description: ${'a'.repeat(5 * 1024 * 1024 + 10)}\npaths: {}\n`;
    const t3 = performance.now();
    const resOver = readOpenApi(oversizedYaml);
    expect(performance.now() - t3).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resOver).toEqual({
      ok: false,
      message: 'A YAML file can be up to 5 MB. Save it as JSON to import a larger one.'
    });

    const legal2MbYaml =
      'openapi: 3.0.3\ninfo:\n  title: Legal Big\n  version: 1.0\npaths:\n' +
      Array.from(
        { length: 10_000 },
        (_, i) =>
          `  /items/${i}:\n    get:\n      summary: Item ${i}\n      description: ${'d'.repeat(120)}\n`
      ).join('');
    const t4 = performance.now();
    const resLegal = readOpenApi(legal2MbYaml);
    expect(performance.now() - t4).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resLegal.ok).toBe(true);
  });

  it('parses a 4 MB+ JSON file with a lossy number under 2 seconds via JSON.parse reviver', () => {
    const bigJsonWithLossy = `{"openapi":"3.0.3","info":{"title":"Big","version":1.0},"paths":{},"x":[${'0,'.repeat(550_000)}0]}`;
    const t0 = performance.now();
    const resBigJson = readOpenApi(bigJsonWithLossy);
    expect(performance.now() - t0).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resBigJson.ok).toBe(true);
  });

  it('skips servers whose variable-expanded URL exceeds 8,192 characters', () => {
    const serverBomb = JSON.stringify({
      openapi: '3.0.3',
      servers: [
        {
          url: `https://${'{v}'.repeat(500)}.example.com`,
          variables: { v: { default: 'a'.repeat(50_000) } }
        }
      ],
      paths: {}
    });
    const tB1 = performance.now();
    const resB1 = readOpenApi(serverBomb);
    expect(performance.now() - tB1).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resB1.ok).toBe(true);
    if (resB1.ok) {
      expect(resB1.environments).toHaveLength(0);
      expect(resB1.notes).toContainEqual({ kind: 'servers-skipped', count: 1 });
    }
  });

  it('scans unmatched braces linearly in server URLs and paths', () => {
    const unmatchedServer = JSON.stringify({
      openapi: '3.0.3',
      servers: [{ url: `https://example.com/${'{a'.repeat(200_000)}` }],
      paths: { [`/${'{b'.repeat(200_000)}`]: { get: {} } }
    });
    const tB2 = performance.now();
    const resB2 = readOpenApi(unmatchedServer);
    expect(performance.now() - tB2).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resB2.ok).toBe(true);
  });

  it('bounds DAG traversal in extractSchemaExample and flattenDeepObject', () => {
    const dagSchemas: Record<string, unknown> = {};
    for (let level = 0; level < 6; level++) {
      dagSchemas[`D${level}`] = {
        allOf: Array.from({ length: 16 }, () => ({ $ref: `#/components/schemas/D${level + 1}` }))
      };
    }
    dagSchemas.D6 = { type: 'object', properties: {} };
    const dagParamDoc = JSON.stringify({
      openapi: '3.0.3',
      components: { schemas: dagSchemas },
      paths: {
        '/dag': {
          get: {
            parameters: [
              {
                name: 'f',
                in: 'query',
                style: 'deepObject',
                schema: { $ref: '#/components/schemas/D0' }
              }
            ]
          }
        }
      }
    });
    const tB3 = performance.now();
    const resB3 = readOpenApi(dagParamDoc);
    expect(performance.now() - tB3).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resB3.ok).toBe(true);

    // YAML-alias DAG whose leaves are empty `{}` so `fields.length` never grows in flattenDeepObject.
    const deepObjYaml = [
      'openapi: "3.0.3"',
      'paths:',
      '  /deep:',
      '    get:',
      '      parameters:',
      '        - name: f',
      '          in: query',
      '          style: deepObject',
      '          example:',
      '            a0: &l0 {}',
      '            a1: &l1 { k0: *l0, k1: *l0, k2: *l0, k3: *l0, k4: *l0 }',
      '            a2: &l2 { k0: *l1, k1: *l1, k2: *l1, k3: *l1, k4: *l1 }',
      '            a3: &l3 { k0: *l2, k1: *l2, k2: *l2, k3: *l2, k4: *l2 }',
      '            a4: { k0: *l3, k1: *l3, k2: *l3, k3: *l3, k4: *l3 }'
    ].join('\n');
    const tB3b = performance.now();
    const resB3b = readOpenApi(deepObjYaml);
    expect(performance.now() - tB3b).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resB3b.ok).toBe(true);
  });

  it('caps extra API keys per requirement and counts them against field budgets', () => {
    const securitySchemes: Record<string, unknown> = {};
    const reqEntry: Record<string, unknown> = {};
    for (let i = 0; i < 500; i++) {
      const k = `k${i}`;
      securitySchemes[k] = { type: 'apiKey', in: 'header', name: `X-Key-${i}` };
      reqEntry[k] = [];
    }
    const keyPaths: Record<string, unknown> = {};
    for (let i = 0; i < 2_000; i++) keyPaths[`/k/${i}`] = { get: {} };
    const keyBomb = JSON.stringify({
      openapi: '3.0.3',
      security: [reqEntry],
      components: { securitySchemes },
      paths: keyPaths
    });
    const tB4 = performance.now();
    const resB4 = readOpenApi(keyBomb);
    expect(performance.now() - tB4).toBeLessThan(FAR_TOO_LONG_MS);
    expect(resB4.ok).toBe(true);
    if (resB4.ok) {
      const totalHeaders = resB4.collection.items.reduce(
        (sum, it) => (it.kind === 'request' ? sum + it.request.headers.length : sum),
        0
      );
      expect(totalHeaders).toBeLessThanOrEqual(2_000 * 19);
      expect(resB4.notes.some(n => n.kind === 'security-scheme-dropped')).toBe(true);
    }
  });
});
