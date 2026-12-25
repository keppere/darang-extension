import { describe, expect, it } from 'vitest';
import type { HttpCollection, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { isCredentialQueryParam, moveRequestSecrets, moveSecrets } from './moveSecrets';

describe('body, mixed-value, fragment and extended credential extraction', () => {
  it('moves credentials from form, multipart text, and JSON bodies while preserving formatting and references', () => {
    const jsonText =
      '{\n  "user": "alice",\n  "auth": {\n    "password": "body-pass",\n    "keep": "{{otherRef}}"\n  }\n}';
    const collection: HttpCollection = {
      ...emptyCollection(),
      items: [
        {
          kind: 'request',
          id: 'r1',
          name: 'Form body',
          request: {
            method: 'POST',
            url: 'https://api.example.com/login',
            params: [],
            headers: [],
            body: {
              kind: 'form',
              fields: [
                { id: 'f1', name: 'username', value: 'alice' },
                { id: 'f2', name: 'password', value: 'form-pass' },
                { id: 'f3', name: 'client_secret', value: 'form-secret' }
              ]
            }
          }
        },
        {
          kind: 'request',
          id: 'r2',
          name: 'Multipart body',
          request: {
            method: 'POST',
            url: 'https://api.example.com/upload',
            params: [],
            headers: [],
            body: {
              kind: 'multipart',
              parts: [
                { kind: 'text', id: 'p1', name: 'api_key', value: 'mp-key' },
                { kind: 'text', id: 'p2', name: 'note', value: 'plain' }
              ]
            }
          }
        },
        {
          kind: 'request',
          id: 'r3',
          name: 'JSON body',
          request: {
            method: 'POST',
            url: 'https://api.example.com/json',
            params: [],
            headers: [],
            body: { kind: 'json', text: jsonText }
          }
        },
        {
          kind: 'request',
          id: 'r4',
          name: 'Text form body',
          request: {
            method: 'POST',
            url: 'https://api.example.com/text-form',
            params: [],
            headers: [],
            body: {
              kind: 'text',
              text: 'grant_type=password&password=raw-pass&client_secret=raw-sec'
            }
          }
        },
        {
          kind: 'request',
          id: 'r5',
          name: 'Unparseable JSON body with credential',
          request: {
            method: 'POST',
            url: 'https://api.example.com/templated-json',
            params: [],
            headers: [],
            body: { kind: 'json', text: '{"id": {{userId}}, "password": "raw-json-pass"}' }
          }
        }
      ]
    };

    const result = moveSecrets(collection);
    expect(result.secrets.map(s => s.value)).toEqual([
      'form-pass',
      'form-secret',
      'mp-key',
      'body-pass'
    ]);

    const r3 = result.collection.items[2];
    if (r3.kind !== 'request' || r3.request.body?.kind !== 'json') throw new Error('expected json');
    expect(r3.request.body.text).toBe(
      '{\n  "user": "alice",\n  "auth": {\n    "password": "{{password_2}}",\n    "keep": "{{otherRef}}"\n  }\n}'
    );

    const r4 = result.collection.items[3];
    if (r4.kind !== 'request' || r4.request.body?.kind !== 'text') throw new Error('expected text');
    expect(r4.request.body.text).toBe(
      'grant_type=password&password=raw-pass&client_secret=raw-sec'
    );

    const r5 = result.collection.items[4];
    if (r5.kind !== 'request' || r5.request.body?.kind !== 'json') throw new Error('expected json');
    expect(r5.request.body.text).toBe('{"id": {{userId}}, "password": "raw-json-pass"}');
    expect(result.credentialsInBody).toBe(3);
  });

  it('splits mixed values into per-stretch secrets while keeping {{references}}', () => {
    const collection: HttpCollection = {
      ...emptyCollection(),
      variables: [{ id: 'v1', name: 'api_key', value: 'prefix_{{envKey}}_suffix' }],
      items: [
        {
          kind: 'request',
          id: 'r1',
          name: 'Mixed',
          request: {
            method: 'GET',
            url: 'https://user:pwPre_{{pwVar}}@api.example.com/x?token=qPre_{{qVar}}#access_token=fPre_{{fVar}}',
            params: [{ id: 'p1', name: 'api_key', value: 'pPre_{{pVar}}' }],
            headers: [{ id: 'h1', name: 'Authorization', value: 'Bearer hPre_{{hVar}}' }],
            auth: { kind: 'bearer', token: 'aPre_{{aVar}}' }
          }
        }
      ]
    };

    const result = moveSecrets(collection);
    expect(result.secrets.map(s => s.value)).toEqual([
      'prefix_',
      '_suffix',
      'pwPre_',
      'qPre_',
      'fPre_',
      'pPre_',
      'hPre_',
      'aPre_'
    ]);
    expect(result.collection.variables).toEqual([
      { id: 'v1', name: 'api_key', value: '{{api_key_2}}{{envKey}}{{api_key_3}}' }
    ]);
    const req = result.collection.items[0];
    if (req.kind !== 'request') throw new Error('expected request');
    expect(req.request.url).toMatch(/https:\/\/user:\{\{[^}]+\}\}\{\{pwVar\}\}@/);
    expect(req.request.url).toMatch(/token=\{\{[^}]+\}\}\{\{qVar\}\}/);
    expect(req.request.url).toMatch(/#access_token=\{\{[^}]+\}\}\{\{fVar\}\}/);
    expect(req.request.params[0].value).toMatch(/^\{\{[^}]+\}\}\{\{pVar\}\}$/);
    expect(req.request.headers[0].value).toMatch(/^Bearer \{\{[^}]+\}\}\{\{hVar\}\}$/);
    expect(req.request.auth).toEqual({
      kind: 'bearer',
      token: expect.stringMatching(/^\{\{[^}]+\}\}\{\{aVar\}\}$/)
    });
  });

  it('moves userinfo without a colon and fragment credentials', () => {
    const request: HttpRequestTemplate = {
      method: 'GET',
      url: 'https://ghp_secretToken12345@github.com/org/repo#access_token=frag-tok&state=ok',
      params: [],
      headers: []
    };
    const result = moveRequestSecrets(request);
    expect(result.secrets.map(s => s.value)).toEqual(['ghp_secretToken12345', 'frag-tok']);
    expect(result.request.url).toBe(
      'https://{{urlToken}}@github.com/org/repo#access_token={{accessToken}}&state=ok'
    );
  });

  it('recognizes extended credential names, token-like key values, unsupported auth extras and string arrays', () => {
    for (const name of [
      'sig',
      'sastoken',
      'pass',
      'jwt',
      'bearer',
      'sessionid',
      'session',
      'sid',
      'PHPSESSID',
      'JSESSIONID',
      'private_key',
      'access_key',
      'secret_access_key',
      'x-auth-token',
      'x-access-token',
      'credential',
      'credentials',
      'auth'
    ]) {
      expect(isCredentialQueryParam(name)).toBe(true);
    }
    expect(isCredentialQueryParam('key')).toBe(false);

    const request: HttpRequestTemplate = {
      method: 'GET',
      url: 'https://api.example.com/items?key=short&sig=abc',
      params: [
        { id: 'p1', name: 'key', value: 'AIzaSyD-1234567890abcdefg' },
        { id: 'p2', name: 'key', value: 'just-a-plain-word-with-no-digits' }
      ],
      headers: [],
      auth: {
        kind: 'unsupported',
        original: {
          type: 'custom',
          nonce: 'n-123',
          opaque: 'op-456',
          cookie: 'c-789',
          credentials: ['arr-sec-1', 'arr-sec-2']
        }
      }
    };
    const result = moveRequestSecrets(request);
    expect(result.secrets.map(s => s.value)).toEqual([
      'abc',
      'AIzaSyD-1234567890abcdefg',
      'n-123',
      'op-456',
      'c-789',
      'arr-sec-1',
      'arr-sec-2'
    ]);
    expect(result.request.url).toBe('https://api.example.com/items?key=short&sig={{sig}}');
    expect(result.request.params[1].value).toBe('just-a-plain-word-with-no-digits');
  });

  it('moves credential-named variables even without type secret', () => {
    const collection: HttpCollection = {
      ...emptyCollection(),
      variables: [
        { id: 'v1', name: 'api_key', value: 'plain-api-key' },
        { id: 'v2', name: 'password', value: 'plain-password' },
        { id: 'v3', name: 'baseUrl', value: 'https://api.example.com' }
      ],
      items: []
    };
    const result = moveSecrets(collection);
    expect(result.secrets).toEqual([
      { name: 'api_key', value: 'plain-api-key' },
      { name: 'password', value: 'plain-password' }
    ]);
    expect(result.collection.variables).toEqual([
      { id: 'v3', name: 'baseUrl', value: 'https://api.example.com' }
    ]);
  });
});
