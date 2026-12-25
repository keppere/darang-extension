import { describe, expect, it } from 'vitest';
import { readCollectionJson } from './readCollectionJson';

describe('collection JSON v2.1 URL, GraphQL, OAuth2 and edge cases', () => {
  it('does not reuse secret or disabled collection variables for :name path variables and moves credential path vars', () => {
    const doc = {
      info: { name: 'PathVarSafety', schema: 'https://schema.example.test/v2.1/collection.json' },
      variable: [
        { key: 'secretId', value: 'top-secret', type: 'secret' },
        { key: 'disabledId', value: 'old-val', disabled: true }
      ],
      item: [
        {
          name: 'Uses secretId path var',
          request: { method: 'GET', url: 'https://api.example.com/a/:secretId/b/:disabledId' }
        },
        {
          name: 'Credential path var',
          request: {
            method: 'GET',
            url: {
              raw: 'https://api.example.com/tokens/:api_key',
              protocol: 'https',
              host: ['api', 'example', 'com'],
              path: ['tokens', ':api_key'],
              variable: [{ key: 'api_key', value: 'path-secret-val' }]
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
    expect(first.request.url).toBe('https://api.example.com/a/{{secretId_2}}/b/{{disabledId_2}}');
    expect(second.request.url).toBe('https://api.example.com/tokens/{{api_key}}');
    expect(res.secrets).toEqual([
      { name: 'secretId', value: 'top-secret' },
      { name: 'api_key', value: 'path-secret-val' }
    ]);
    expect(res.collection.variables.map(v => v.name)).toContain('secretId_2');
    expect(res.collection.variables.map(v => v.name)).toContain('disabledId_2');
    expect(res.collection.variables.map(v => v.name)).not.toContain('api_key');
  });

  it('handles GraphQL object variables, keeps operationName, and refuses too-deep GraphQL variables', () => {
    const doc = {
      info: { name: 'Gql', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'Obj vars + op',
          request: {
            method: 'POST',
            url: 'https://api.example.com/graphql',
            body: {
              mode: 'graphql',
              graphql: {
                query: 'query GetViewer($id: ID!) { viewer(id: $id) { id } }',
                operationName: 'GetViewer',
                variables: { id: 7 }
              }
            }
          }
        }
      ]
    };
    const res = readCollectionJson(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (res.ok) {
      const req = res.collection.items[0];
      if (req.kind !== 'request') throw new Error('expected request');
      expect(req.request.body).toEqual({
        kind: 'json',
        text: JSON.stringify({
          query: 'query GetViewer($id: ID!) { viewer(id: $id) { id } }',
          operationName: 'GetViewer',
          variables: { id: 7 }
        })
      });
    }

    const deepGql = {
      info: { name: 'DeepGql', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'Too deep',
          request: {
            method: 'POST',
            url: 'https://api.example.com/graphql',
            body: {
              mode: 'graphql',
              graphql: {
                query: 'query { ok }',
                variables: '['.repeat(120) + ']'.repeat(120)
              }
            }
          }
        }
      ]
    };
    expect(readCollectionJson(JSON.stringify(deepGql)).ok).toBe(false);
  });

  it('reads numeric port, raw query with host, and keeps fragments with # before ?', () => {
    const doc = {
      info: { name: 'Urls', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'Host + numeric port + raw query + fragment',
          request: {
            method: 'GET',
            url: {
              raw: 'https://api.example.com:8443/v1/items?page=2&sort=asc#results',
              protocol: 'https',
              host: ['api', 'example', 'com'],
              port: 8443,
              path: ['v1', 'items']
            }
          }
        },
        {
          name: 'Hash before question mark',
          request: {
            method: 'GET',
            url: 'https://api.example.com/page#section?not=query'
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
    expect(first.request.url).toBe('https://api.example.com:8443/v1/items#results');
    expect(first.request.params.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'page', value: '2' },
      { name: 'sort', value: 'asc' }
    ]);
    expect(second.request.url).toBe('https://api.example.com/page#section?not=query');
    expect(second.request.params).toEqual([]);
  });

  it('keeps unsupported OAuth 2.0 grants as unsupported with a note while allowing PKCE', () => {
    const doc = {
      info: { name: 'OAuth', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'PKCE',
          request: {
            method: 'GET',
            url: 'https://api.example.com/pkce',
            auth: {
              type: 'oauth2',
              oauth2: [{ key: 'grant_type', value: 'authorization_code_with_pkce' }]
            }
          }
        },
        {
          name: 'Password grant',
          request: {
            method: 'GET',
            url: 'https://api.example.com/pw',
            auth: {
              type: 'oauth2',
              oauth2: [
                { key: 'grant_type', value: 'password_credentials' },
                { key: 'password', value: 'oauth-user-pass' }
              ]
            }
          }
        }
      ]
    };
    const res = readCollectionJson(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const pkce = res.collection.items[0];
    const pw = res.collection.items[1];
    if (pkce.kind !== 'request' || pw.kind !== 'request') throw new Error('expected requests');
    expect(pkce.request.auth?.kind).toBe('oauth2');
    expect(pw.request.auth?.kind).toBe('unsupported');
    expect(res.notes).toContainEqual({
      kind: 'unsupported-auth',
      name: 'oauth2 (password_credentials)'
    });
    expect(res.secrets.map(s => s.value)).toContain('oauth-user-pass');
  });

  it('ignores scripts on dropped entries, ignores disabled Content-Type, and counts string file paths', () => {
    const doc = {
      info: { name: 'Edge', schema: 'https://schema.example.test/v2.1/collection.json' },
      item: [
        {
          name: 'Dropped entry',
          event: [{ listen: 'test', script: { exec: ['console.log(1)'] } }]
        },
        {
          name: 'Disabled CT raw',
          request: {
            method: 'POST',
            url: 'https://api.example.com/raw',
            header: [{ key: 'Content-Type', value: 'application/json', disabled: true }],
            body: { mode: 'raw', raw: 'plain text' }
          }
        },
        {
          name: 'String file body',
          request: {
            method: 'PUT',
            url: 'https://api.example.com/file',
            body: { mode: 'file', file: '/etc/passwd' }
          }
        }
      ]
    };
    const res = readCollectionJson(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.collection.items).toHaveLength(2);
    expect(res.notes.some(n => n.kind === 'scripts-kept')).toBe(false);
    const rawItem = res.collection.items[0];
    if (rawItem.kind !== 'request') throw new Error('expected request');
    expect(rawItem.request.body).toEqual({ kind: 'text', text: 'plain text' });
    expect(res.notes).toContainEqual({ kind: 'file-path-cleared', count: 1 });
  });
});
