import { describe, expect, it } from 'vitest';
import type { HttpCollection, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { findLiteralSecrets } from '@ext/http/shared/literalSecrets';
import { isCredentialQueryParam, moveRequestSecrets, moveSecrets } from './moveSecrets';

describe('moveSecrets', () => {
  it('moves credentials from auth, headers, query params, URL passwords and secret variables', () => {
    const collection: HttpCollection = {
      ...emptyCollection(),
      variables: [
        { id: 'v1', name: 'baseUrl', value: 'https://api.example.com' },
        { id: 'v2', name: 'serviceSecret', value: 'secret-from-var' },
        { id: 'v3', name: 'disabledSecret', value: 'should-vanish', enabled: false }
      ],
      auth: { kind: 'bearer', token: 'root-token' },
      items: [
        {
          kind: 'folder',
          id: 'f1',
          name: 'Auth folder',
          auth: { kind: 'basic', username: 'admin', password: 'folder-password' }
        },
        {
          kind: 'request',
          id: 'r1',
          parentId: 'f1',
          name: 'Call',
          request: {
            method: 'POST',
            url: 'https://user:url-pass@api.example.com/items?api_key=query-secret&page=2',
            params: [
              { id: 'p1', name: 'access_token', value: 'param-token' },
              { id: 'p2', name: 'limit', value: '20' }
            ],
            headers: [
              { id: 'h1', name: 'Authorization', value: 'Bearer header-token' },
              { id: 'h2', name: 'X-Api-Key', value: 'header-api-key' },
              { id: 'h3', name: 'Cookie', value: 'session=abc123; prefs={{savedPrefs}}' },
              { id: 'h4', name: 'Accept', value: 'application/json' }
            ],
            auth: {
              kind: 'oauth2',
              grant: 'client-credentials',
              authorizationUrl: '',
              tokenUrl: 'https://auth.example.com/token',
              clientId: 'client-1',
              clientSecret: 'oauth-secret',
              scope: 'read'
            }
          }
        }
      ]
    };

    const result = moveSecrets(collection, { secretVariableIds: new Set(['v2', 'v3']) });

    expect(findLiteralSecrets(result.collection)).toEqual([]);
    expect(result.collection.variables).toEqual([
      { id: 'v1', name: 'baseUrl', value: 'https://api.example.com' }
    ]);
    expect(result.collection.auth).toEqual({ kind: 'bearer', token: '{{bearerToken}}' });

    const folder = result.collection.items[0];
    expect(folder.kind === 'folder' && folder.auth).toEqual({
      kind: 'basic',
      username: 'admin',
      password: '{{basicPassword}}'
    });

    const reqItem = result.collection.items[1];
    if (reqItem.kind !== 'request') throw new Error('expected request');
    expect(reqItem.request.url).toBe(
      'https://user:{{urlPassword}}@api.example.com/items?api_key={{apiKey}}&page=2'
    );
    expect(reqItem.request.params).toEqual([
      { id: 'p1', name: 'access_token', value: '{{accessToken}}' },
      { id: 'p2', name: 'limit', value: '20' }
    ]);
    expect(reqItem.request.headers).toEqual([
      { id: 'h1', name: 'Authorization', value: 'Bearer {{bearerToken_2}}' },
      { id: 'h2', name: 'X-Api-Key', value: '{{xApiKey}}' },
      { id: 'h3', name: 'Cookie', value: 'session={{cookieSession}}; prefs={{savedPrefs}}' },
      { id: 'h4', name: 'Accept', value: 'application/json' }
    ]);
    expect(reqItem.request.auth).toEqual({
      kind: 'oauth2',
      grant: 'client-credentials',
      authorizationUrl: '',
      tokenUrl: 'https://auth.example.com/token',
      clientId: 'client-1',
      clientSecret: '{{oauthClientSecret}}',
      scope: 'read'
    });

    const serialized = JSON.stringify(result.collection);
    for (const secret of result.secrets) {
      expect(serialized).not.toContain(secret.value);
    }
    expect(serialized).not.toContain('should-vanish');
  });

  it('moves a key that stands for a user name, and headers that are credentials by their name', () => {
    const key = 'sk_live_51Abcdef1234567890';
    const moved = moveRequestSecrets({
      method: 'GET',
      url: `https://${key}:@api.test/v1`,
      params: [],
      headers: [{ id: 'h', name: 'Session-Id', value: 'abc123' }]
    });
    expect(moved.request.url).toMatch(/^https:\/\/\{\{\w+\}\}:@api\.test\/v1$/);
    expect(moved.request.headers[0].value).toMatch(/^\{\{\w+\}\}$/);
    expect(moved.secrets.map(({ value }) => value).sort()).toEqual(['abc123', key].sort());
  });

  it('reuses the same name for identical values and allocates free names for distinct values', () => {
    const collection: HttpCollection = {
      ...emptyCollection(),
      variables: [{ id: 'v1', name: 'bearerToken', value: '{{existingRef}}' }],
      items: [
        {
          kind: 'request',
          id: 'r1',
          name: 'First',
          request: {
            method: 'GET',
            url: 'https://api.example.com/1',
            params: [],
            headers: [],
            auth: { kind: 'bearer', token: 'shared-secret' }
          }
        },
        {
          kind: 'request',
          id: 'r2',
          name: 'Second',
          request: {
            method: 'GET',
            url: 'https://api.example.com/2',
            params: [],
            headers: [{ id: 'h1', name: 'Authorization', value: 'Bearer shared-secret' }]
          }
        },
        {
          kind: 'request',
          id: 'r3',
          name: 'Third',
          request: {
            method: 'GET',
            url: 'https://api.example.com/3',
            params: [],
            headers: [],
            auth: { kind: 'bearer', token: 'different-secret' }
          }
        }
      ]
    };

    const result = moveSecrets(collection);
    expect(result.secrets).toEqual([
      { name: 'bearerToken_2', value: 'shared-secret' },
      { name: 'bearerToken_3', value: 'different-secret' }
    ]);
    const r1 = result.collection.items[0];
    const r2 = result.collection.items[1];
    const r3 = result.collection.items[2];
    if (r1.kind !== 'request' || r2.kind !== 'request' || r3.kind !== 'request') {
      throw new Error('expected requests');
    }
    expect(r1.request.auth).toEqual({ kind: 'bearer', token: '{{bearerToken_2}}' });
    expect(r2.request.headers[0].value).toBe('Bearer {{bearerToken_2}}');
    expect(r3.request.auth).toEqual({ kind: 'bearer', token: '{{bearerToken_3}}' });
  });

  it('leaves existing variable references untouched', () => {
    const request: HttpRequestTemplate = {
      method: 'GET',
      url: 'https://api.example.com/users?api_key={{myKey}}',
      params: [{ id: 'p1', name: 'token', value: '{{myToken}}' }],
      headers: [
        { id: 'h1', name: 'Authorization', value: 'Bearer {{myToken}}' },
        { id: 'h2', name: 'X-Api-Key', value: '{{myKey}}' }
      ],
      auth: { kind: 'basic', username: 'u', password: '{{myPass}}' }
    };

    const result = moveRequestSecrets(request);
    expect(result.secrets).toEqual([]);
    expect(result.request).toEqual(request);
  });

  it('identifies credential query parameter names without flagging normal keys', () => {
    expect(isCredentialQueryParam('api_key')).toBe(true);
    expect(isCredentialQueryParam('X-API-KEY')).toBe(true);
    expect(isCredentialQueryParam('access_token')).toBe(true);
    expect(isCredentialQueryParam('client_secret')).toBe(true);
    expect(isCredentialQueryParam('page')).toBe(false);
    expect(isCredentialQueryParam('sort_key')).toBe(false);
    expect(isCredentialQueryParam('code')).toBe(false);
  });

  it('scrubs literal credentials inside unsupported auth originals while keeping metadata', () => {
    const collection: HttpCollection = {
      ...emptyCollection(),
      auth: {
        kind: 'unsupported',
        original: {
          type: 'awsv4',
          awsv4: [
            { key: 'accessKey', value: 'AKIA-LITERAL', type: 'string' },
            { key: 'secretKey', value: 'aws-secret-val', type: 'string' },
            { key: 'sessionToken', value: 'aws-sess-tok', type: 'string' },
            { key: 'region', value: 'us-east-1', type: 'string' }
          ]
        }
      },
      items: [
        {
          kind: 'folder',
          id: 'f1',
          name: 'Digest folder',
          auth: {
            kind: 'unsupported',
            original: {
              type: 'digest',
              digest: [
                { key: 'username', value: 'alice' },
                { key: 'password', value: 'digest-pass' },
                { key: 'algorithm', value: 'SHA-256' }
              ]
            }
          }
        },
        {
          kind: 'request',
          id: 'r1',
          name: 'Hawk call',
          request: {
            method: 'GET',
            url: 'https://api.example.com/hawk',
            params: [],
            headers: [],
            auth: {
              kind: 'unsupported',
              original: {
                type: 'hawk',
                hawk: {
                  authId: 'hawk-id',
                  authKey: 'hawk-key-secret',
                  passphrase: 'my-passphrase',
                  userCredential: 'cred-val',
                  algorithm: 'sha256',
                  alreadyRef: '{{keptRef}}'
                }
              }
            }
          }
        }
      ]
    };

    const result = moveSecrets(collection);
    expect(result.secrets.map(s => s.value)).toEqual([
      'AKIA-LITERAL',
      'aws-secret-val',
      'aws-sess-tok',
      'digest-pass',
      'hawk-key-secret',
      'my-passphrase',
      'cred-val'
    ]);

    const serialized = JSON.stringify(result.collection);
    for (const secret of result.secrets) {
      expect(serialized).not.toContain(secret.value);
    }

    expect(result.collection.auth).toEqual({
      kind: 'unsupported',
      original: {
        type: 'awsv4',
        awsv4: [
          { key: 'accessKey', value: '{{accessKey}}', type: 'string' },
          { key: 'secretKey', value: '{{secretKey}}', type: 'string' },
          { key: 'sessionToken', value: '{{sessionToken}}', type: 'string' },
          { key: 'region', value: 'us-east-1', type: 'string' }
        ]
      }
    });

    const req = result.collection.items[1];
    if (req.kind !== 'request') throw new Error('expected request');
    expect(req.request.auth).toEqual({
      kind: 'unsupported',
      original: {
        type: 'hawk',
        hawk: {
          authId: 'hawk-id',
          authKey: '{{authKey}}',
          passphrase: '{{passphrase}}',
          userCredential: '{{userCredential}}',
          algorithm: 'sha256',
          alreadyRef: '{{keptRef}}'
        }
      }
    });
  });

  it('keeps secret variables whose value is only a reference and counts disabled secrets', () => {
    const collection: HttpCollection = {
      ...emptyCollection(),
      variables: [
        { id: 'v1', name: 'aliasToken', value: '{{otherToken}}', description: 'Forwarded' },
        { id: 'v2', name: 'disabledSecret', value: 'hidden-val', enabled: false },
        { id: 'v3', name: 'disabledSecret2', value: 'hidden-val-2', enabled: false }
      ],
      items: []
    };

    const result = moveSecrets(collection, {
      secretVariableIds: new Set(['v1', 'v2', 'v3'])
    });

    expect(result.collection.variables).toEqual([
      { id: 'v1', name: 'aliasToken', value: '{{otherToken}}', description: 'Forwarded' }
    ]);
    expect(result.secrets).toEqual([]);
    expect(result.disabledSecretsSkipped).toBe(2);
  });
});
