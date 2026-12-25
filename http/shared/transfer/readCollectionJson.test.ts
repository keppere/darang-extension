import { describe, expect, it } from 'vitest';
import { findLiteralSecrets } from '@ext/http/shared/literalSecrets';
import { prepareRequest } from '@ext/http/shared/prepareRequest';
import { createVariableScope } from '@ext/http/shared/variables';
import { MAX_IMPORT_ITEMS } from './bounds';
import {
  readCollectionJson,
  type ImportedFolder,
  type ImportedRequestItem
} from './readCollectionJson';

describe('readCollectionJson', () => {
  it('imports nested folders, URL objects with path variables, bodies, auth, scripts and examples', () => {
    const doc = {
      info: {
        name: 'Sample API',
        schema: 'https://schema.example.test/collection/v2.1.0/collection.json'
      },
      variable: [
        { key: 'baseUrl', value: 'https://api.example.com' },
        { key: 'apiSecret', value: 's3cr3t-var', type: 'secret' }
      ],
      auth: {
        type: 'bearer',
        bearer: [{ key: 'token', value: 'root-secret-token', type: 'string' }]
      },
      item: [
        {
          name: 'Users',
          description: { content: 'User endpoints', type: 'text/markdown' },
          auth: {
            type: 'apikey',
            apikey: [
              { key: 'key', value: 'X-Api-Key' },
              { key: 'value', value: 'folder-key' },
              { key: 'in', value: 'header' }
            ]
          },
          event: [{ listen: 'prerequest', script: { exec: ['// setup'] } }],
          item: [
            {
              name: 'Get user',
              event: [{ listen: 'test', script: { exec: ['line 1', 'line 2'] } }],
              response: [
                { name: '200 OK', status: 'OK' },
                { name: '404', status: 'Not Found' }
              ],
              request: {
                method: 'GET',
                description: 'Fetches one user',
                url: {
                  raw: '{{baseUrl}}/users/:userId?active=true',
                  host: ['{{baseUrl}}'],
                  path: ['users', ':userId'],
                  query: [
                    { key: 'active', value: 'true' },
                    { key: 'debug', value: '1', disabled: true, description: 'Debug flag' }
                  ],
                  variable: [{ key: 'userId', value: '42', description: 'Target user' }]
                },
                header: [
                  { key: 'Accept', value: 'application/json' },
                  { key: 'X-Off', value: '0', disabled: true }
                ]
              }
            },
            {
              name: 'GraphQL query',
              request: {
                method: 'POST',
                url: 'https://api.example.com/graphql',
                auth: { type: 'noauth' },
                body: {
                  mode: 'graphql',
                  graphql: { query: 'query { viewer { id } }', variables: '{"limit": 5}' }
                }
              }
            },
            {
              name: 'Upload',
              request: {
                method: 'POST',
                url: 'https://api.example.com/upload',
                auth: { type: 'digest', digest: [{ key: 'realm', value: 'test' }] },
                body: {
                  mode: 'formdata',
                  formdata: [
                    { key: 'title', value: 'Report' },
                    { key: 'file', type: 'file', src: '/etc/passwd', contentType: 'text/plain' }
                  ]
                }
              }
            }
          ]
        }
      ]
    };

    const result = readCollectionJson(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(findLiteralSecrets(result.collection)).toEqual([]);
    expect(result.secrets).toEqual([
      { name: 'apiSecret', value: 's3cr3t-var' },
      { name: 'bearerToken', value: 'root-secret-token' },
      { name: 'xApiKey', value: 'folder-key' }
    ]);

    expect(result.collection.variables.map(v => ({ name: v.name, value: v.value }))).toEqual([
      { name: 'baseUrl', value: 'https://api.example.com' },
      { name: 'userId', value: '42' }
    ]);

    expect(result.collection.items).toHaveLength(4);
    const folder = result.collection.items[0] as ImportedFolder;
    const getUser = result.collection.items[1] as ImportedRequestItem;
    const gql = result.collection.items[2] as ImportedRequestItem;
    const upload = result.collection.items[3] as ImportedRequestItem;

    expect(folder.kind).toBe('folder');
    expect(folder.docs).toEqual({ markdown: 'User endpoints' });
    expect(folder.importedScripts).toEqual([{ listen: 'prerequest', text: '// setup' }]);
    expect(folder.auth).toEqual({
      kind: 'api-key',
      placement: 'header',
      name: 'X-Api-Key',
      value: '{{xApiKey}}'
    });

    expect(getUser.parentId).toBe(folder.id);
    expect(getUser.request.url).toBe('{{baseUrl}}/users/{{userId}}');
    expect(getUser.request.auth).toEqual({ kind: 'inherit' });
    expect(getUser.docs).toEqual({ markdown: 'Fetches one user' });
    expect(getUser.importedScripts).toEqual([{ listen: 'test', text: 'line 1\nline 2' }]);
    expect(
      getUser.request.params.map(({ name, value, enabled }) => ({ name, value, enabled }))
    ).toEqual([
      { name: 'active', value: 'true', enabled: undefined },
      { name: 'debug', value: '1', enabled: false }
    ]);

    expect(gql.request.auth).toEqual({ kind: 'none' });
    expect(gql.request.body).toEqual({
      kind: 'json',
      text: JSON.stringify({ query: 'query { viewer { id } }', variables: { limit: 5 } })
    });

    expect(upload.request.auth).toEqual({
      kind: 'unsupported',
      original: { type: 'digest', digest: [{ key: 'realm', value: 'test' }] }
    });
    expect(upload.request.body?.kind).toBe('multipart');
    if (upload.request.body?.kind === 'multipart') {
      const filePart = upload.request.body.parts[1];
      expect(filePart.kind).toBe('file');
      if (filePart.kind === 'file') expect(filePart.path).toBe('');
    }

    expect(getUser.examples).toEqual([
      { id: 'ex_1', name: '200 OK', status: 0, statusText: 'OK', headers: [] },
      { id: 'ex_2', name: '404', status: 0, statusText: 'Not Found', headers: [] }
    ]);
    expect(result.notes).toEqual(
      expect.arrayContaining([
        { kind: 'secrets-moved', count: 3 },
        { kind: 'file-path-cleared', count: 1 },
        { kind: 'scripts-kept', count: 2 },
        { kind: 'graphql-converted', count: 1 },
        { kind: 'unsupported-auth', name: 'digest' }
      ])
    );
  });

  it('rejects non-collection JSON, deep nesting, item overflow and neutralizes __proto__', () => {
    expect(readCollectionJson('not json').ok).toBe(false);
    expect(readCollectionJson('{}').ok).toBe(false);

    // 105 nested folders exceeds depth 100
    let nested: Record<string, unknown> = { name: 'leaf', item: [] };
    for (let i = 0; i < 105; i++) nested = { name: `f${i}`, item: [nested] };
    expect(readCollectionJson(JSON.stringify({ info: { name: 'deep' }, item: [nested] })).ok).toBe(
      false
    );

    // Over 20,000 items
    const many = Array.from({ length: MAX_IMPORT_ITEMS + 1 }, (_, idx) => ({
      name: `r${idx}`,
      request: 'https://example.com'
    }));
    expect(readCollectionJson(JSON.stringify({ info: { name: 'big' }, item: many })).ok).toBe(
      false
    );

    // Prototype pollution in unsupported auth
    const protoJson =
      '{"info":{"name":"p"},"item":[{"name":"r","request":{"method":"GET","url":"https://example.com","auth":{"type":"custom","__proto__":{"polluted":true}}}}]}';
    const res = readCollectionJson(protoJson);
    expect(res.ok).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('converts :id path variables in string URLs without touching ports, and handles templated GraphQL', () => {
    const doc = {
      info: { name: 'PathVars', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'Get item',
          request: {
            method: 'GET',
            url: 'https://api.example.com:8443/orgs/:orgId/items/:itemId?limit=10'
          }
        },
        {
          name: 'Templated GQL',
          request: {
            method: 'POST',
            url: 'https://api.example.com/graphql',
            body: {
              mode: 'graphql',
              graphql: {
                query: 'query ($id: ID!) { node(id: $id) { id } }',
                variables: '{"id": {{itemId}}}'
              }
            }
          }
        }
      ]
    };
    const res = readCollectionJson(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const first = res.collection.items[0];
    const second = res.collection.items[1];
    if (first.kind !== 'request' || second.kind !== 'request') throw new Error('expected requests');
    expect(first.request.url).toBe('https://api.example.com:8443/orgs/{{orgId}}/items/{{itemId}}');
    expect(res.collection.variables.map(v => v.name)).toEqual(['orgId', 'itemId']);
    expect(second.request.body).toEqual({
      kind: 'json',
      text: '{"query":"query ($id: ID!) { node(id: $id) { id } }","variables":{"id": {{itemId}}}}'
    });
  });

  it('notes disabled-secrets-skipped when disabled secret variables are omitted', () => {
    const doc = {
      info: { name: 'DisabledSecrets', schema: 'https://schema.example.test/v2.1/collection.json' },
      variable: [
        { key: 'activeSecret', value: 'live-val', type: 'secret' },
        { key: 'oldSecret', value: 'dead-val', type: 'secret', disabled: true },
        { key: 'refSecret', value: '{{activeSecret}}', type: 'secret' }
      ],
      item: []
    };
    const res = readCollectionJson(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.secrets).toEqual([{ name: 'activeSecret', value: 'live-val' }]);
    expect(res.collection.variables.map(v => ({ name: v.name, value: v.value }))).toEqual([
      { name: 'refSecret', value: '{{activeSecret}}' }
    ]);
    expect(res.notes).toContainEqual({ kind: 'disabled-secrets-skipped', count: 1 });
  });

  it('gives distinct non-empty path variable values free names and shares the first for empty values', () => {
    const urlWithVar = (path: string[], key: string, value: string) => ({
      raw: `https://api.example.com/${path.join('/')}`,
      protocol: 'https',
      host: ['api', 'example', 'com'],
      path,
      variable: [{ key, value }]
    });
    const doc = {
      info: { name: 'PathVars', schema: 'https://schema.example.test/v2.1/collection.json' },
      variable: [{ key: 'id', value: 'collection-id' }],
      item: [
        {
          name: 'Get user',
          request: { method: 'GET', url: urlWithVar(['users', ':id'], 'id', '5') }
        },
        {
          name: 'Get order',
          request: { method: 'GET', url: urlWithVar(['orders', ':id'], 'id', '9') }
        },
        {
          name: 'Get same user',
          request: { method: 'GET', url: urlWithVar(['users', ':id', 'profile'], 'id', '5') }
        },
        {
          name: 'Get empty id',
          request: { method: 'GET', url: 'https://api.example.com/items/:id' }
        },
        {
          name: 'Slug A',
          request: { method: 'GET', url: urlWithVar(['a', ':slug'], 'slug', 'alpha') }
        },
        {
          name: 'Slug B',
          request: { method: 'GET', url: urlWithVar(['b', ':slug'], 'slug', 'beta') }
        },
        { name: 'Slug empty', request: { method: 'GET', url: 'https://api.example.com/c/:slug' } }
      ]
    };

    const res = readCollectionJson(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const urls = res.collection.items.map(item =>
      item.kind === 'request' ? item.request.url : ''
    );
    expect(urls).toEqual([
      'https://api.example.com/users/{{id_2}}',
      'https://api.example.com/orders/{{id_3}}',
      'https://api.example.com/users/{{id_2}}/profile',
      'https://api.example.com/items/{{id}}',
      'https://api.example.com/a/{{slug}}',
      'https://api.example.com/b/{{slug_2}}',
      'https://api.example.com/c/{{slug}}'
    ]);
    expect(res.collection.variables.map(v => ({ name: v.name, value: v.value }))).toEqual([
      { name: 'id', value: 'collection-id' },
      { name: 'id_2', value: '5' },
      { name: 'id_3', value: '9' },
      { name: 'slug', value: 'alpha' },
      { name: 'slug_2', value: 'beta' }
    ]);
  });

  it('decodes percent-encoded string URL queries without double-encoding or mangling + through prepareRequest', () => {
    const doc = {
      info: { name: 'QueryEnc', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'Search',
          request: {
            method: 'GET',
            url: 'https://api.example.com/search?q=a%20b&plus=a+b&enc=a%2Bb'
          }
        }
      ]
    };
    const res = readCollectionJson(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const item = res.collection.items[0];
    if (item.kind !== 'request') throw new Error('expected request');

    expect(item.request.params.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'q', value: 'a b' },
      { name: 'plus', value: 'a+b' },
      { name: 'enc', value: 'a+b' }
    ]);

    const prepared = prepareRequest(
      item.request,
      createVariableScope({ collection: res.collection })
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.request.url.text).toBe(
      'https://api.example.com/search?q=a%20b&plus=a%2Bb&enc=a%2Bb'
    );
  });
});
