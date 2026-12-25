import { describe, expect, it } from 'vitest';
import type { HttpCollection, HttpItem } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, COLLECTION_VERSION } from '@ext/http/shared/collectionDocument';
import { MAX_IMPORT_ITEMS } from './bounds';
import { moveSecrets } from './moveSecrets';
import { readCollectionJson } from './readCollectionJson';
import { readEnvironmentJson } from './readEnvironmentJson';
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
});
