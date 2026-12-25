import { describe, expect, it } from 'vitest';
import { createRefResolver } from './openApiRefs';
import { appendExtraSecurityCredentials, createOpenApiSecurity } from './openApiSecurity';

describe('createOpenApiSecurity', () => {
  it('supports basic, bearer, apiKey header/query, oauth2 grants with bounded scope union, and notes unsupported', () => {
    const root: Record<string, unknown> = {
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' },
          basicAuth: { type: 'http', scheme: 'basic' },
          headerKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
          queryKey: { type: 'apiKey', in: 'query', name: 'api_key' },
          cookieKey: { type: 'apiKey', in: 'cookie', name: 'sid' },
          oidc: { type: 'openIdConnect', openIdConnectUrl: 'https://auth.example.com/.well-known' },
          oauth: {
            type: 'oauth2',
            flows: {
              authorizationCode: {
                authorizationUrl: 'https://auth.example.com/authorize',
                tokenUrl: 'https://auth.example.com/token',
                scopes: { 'read:all': 'Read', 'write:all': 'Write' }
              }
            }
          },
          m2m: {
            type: 'oauth2',
            flows: {
              clientCredentials: {
                tokenUrl: 'https://auth.example.com/m2m/token',
                scopes: { 'svc:run': 'Run' }
              }
            }
          }
        }
      },
      security: [{ cookieKey: [] }, { oauth: ['read:users'] }]
    };
    const resolver = createRefResolver(root);
    const opSecurities = [
      [{ oauth: ['write:users', 'read:users'] }],
      [],
      [{ basicAuth: [] }],
      [{ headerKey: [] }],
      [{ queryKey: [] }],
      [{ m2m: [] }],
      [{ oidc: [] }],
      [{ bearerAuth: [] }]
    ];

    const sec = createOpenApiSecurity(root, opSecurities, resolver);
    expect(sec.collectionAuth).toEqual({
      kind: 'oauth2',
      grant: 'authorization-code',
      authorizationUrl: 'https://auth.example.com/authorize',
      tokenUrl: 'https://auth.example.com/token',
      clientId: '{{oauthClientId}}',
      clientSecret: '{{oauthClientSecret}}',
      scope: 'read:users write:users'
    });

    expect(sec.resolveOperationSecurity(undefined)).toEqual({
      auth: { kind: 'inherit' },
      extraCredentials: []
    });
    expect(sec.resolveOperationSecurity(opSecurities[0])).toEqual({
      auth: { kind: 'inherit' },
      extraCredentials: []
    });
    expect(sec.resolveOperationSecurity(opSecurities[1])).toEqual({
      auth: { kind: 'none' },
      extraCredentials: []
    });
    expect(sec.resolveOperationSecurity(opSecurities[2]).auth).toEqual({
      kind: 'basic',
      username: '{{basicUsername}}',
      password: '{{basicPassword}}'
    });
    expect(sec.resolveOperationSecurity(opSecurities[3]).auth).toEqual({
      kind: 'api-key',
      placement: 'header',
      name: 'X-Api-Key',
      value: '{{xApiKey}}'
    });
    expect(sec.resolveOperationSecurity(opSecurities[4]).auth).toEqual({
      kind: 'api-key',
      placement: 'query',
      name: 'api_key',
      value: '{{apiKey}}'
    });
    expect(sec.resolveOperationSecurity(opSecurities[5]).auth).toEqual({
      kind: 'oauth2',
      grant: 'client-credentials',
      authorizationUrl: '',
      tokenUrl: 'https://auth.example.com/m2m/token',
      clientId: '{{m2mClientId}}',
      clientSecret: '{{m2mClientSecret}}',
      scope: 'svc:run'
    });
    expect(sec.resolveOperationSecurity(opSecurities[6]).auth).toEqual({ kind: 'none' });
    expect(sec.resolveOperationSecurity(opSecurities[7]).auth).toEqual({
      kind: 'bearer',
      token: '{{apiToken}}'
    });

    expect(sec.getUnsupportedSchemes().get('openIdConnect')).toBe(1);
    const placeholders = sec.getPlaceholderSecrets();
    expect(placeholders.every(s => s.value === '')).toBe(true);
    expect(placeholders.map(s => s.name)).toContain('apiToken');
    expect(placeholders.map(s => s.name)).toContain('oauthClientId');
    expect(placeholders.map(s => s.name)).toContain('oauthClientSecret');
  });

  it('bounds huge OAuth2 scope lists', () => {
    const manyScopes = Array.from({ length: 500 }, (_, i) => `scope_${i}_${'x'.repeat(30)}`);
    const root: Record<string, unknown> = {
      components: {
        securitySchemes: {
          oauth: {
            type: 'oauth2',
            flows: {
              clientCredentials: {
                tokenUrl: 'https://auth.example.com/token',
                scopes: {}
              }
            }
          }
        }
      },
      security: [{ oauth: manyScopes }]
    };
    const sec = createOpenApiSecurity(root, [], createRefResolver(root));
    expect(sec.collectionAuth?.kind).toBe('oauth2');
    if (sec.collectionAuth?.kind === 'oauth2') {
      expect(sec.collectionAuth.scope.length).toBeLessThanOrEqual(2000);
    }
  });

  it('keeps extra API keys in combined requirements as headers/query params and notes dropped schemes', () => {
    const root: Record<string, unknown> = {
      components: {
        securitySchemes: {
          key: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
          app: { type: 'apiKey', in: 'header', name: 'X-App' },
          tenant: { type: 'apiKey', in: 'query', name: 'tenant_id' },
          bearer: { type: 'http', scheme: 'bearer' },
          basic: { type: 'http', scheme: 'basic' }
        }
      },
      security: [{ key: [], app: [] }]
    };
    const sec = createOpenApiSecurity(
      root,
      [[], [{ bearer: [], tenant: [] }], [{ bearer: [], basic: [] }]],
      createRefResolver(root)
    );
    expect(sec.collectionAuth).toEqual({
      kind: 'api-key',
      placement: 'header',
      name: 'X-Api-Key',
      value: '{{xApiKey}}'
    });
    expect(sec.resolveOperationSecurity(undefined)).toEqual({
      auth: { kind: 'inherit' },
      extraCredentials: [{ placement: 'header', name: 'X-App', value: '{{xApp}}' }]
    });
    expect(sec.resolveOperationSecurity([])).toEqual({
      auth: { kind: 'none' },
      extraCredentials: []
    });
    expect(sec.resolveOperationSecurity([{ bearer: [], tenant: [] }])).toEqual({
      auth: { kind: 'bearer', token: '{{apiToken}}' },
      extraCredentials: [{ placement: 'query', name: 'tenant_id', value: '{{tenantId}}' }]
    });
    expect(sec.resolveOperationSecurity([{ bearer: [], basic: [] }])).toEqual({
      auth: { kind: 'bearer', token: '{{apiToken}}' },
      extraCredentials: []
    });
    expect(sec.getDroppedSchemes().get('basic')).toBe(1);
    expect(sec.getPlaceholderSecrets().map(s => s.name)).toEqual([
      'xApiKey',
      'xApp',
      'apiToken',
      'tenantId'
    ]);
  });

  it('notes undefined schemes, inherits auth on malformed operation security, and caps requirement schemes and extra fields', () => {
    const schemes: Record<string, unknown> = {
      bearer: { type: 'http', scheme: 'bearer' }
    };
    const bigReq: Record<string, unknown> = {};
    for (let i = 0; i < 25; i++) {
      const key = `k${i}`;
      schemes[key] = { type: 'apiKey', in: 'header', name: `X-K-${i}` };
      bigReq[key] = [];
    }
    const root: Record<string, unknown> = {
      components: { securitySchemes: schemes },
      security: [{ bearer: [] }]
    };
    const sec = createOpenApiSecurity(
      root,
      [[{ typoScheme: [] }], 'not-an-array', [bigReq]],
      createRefResolver(root)
    );
    expect(sec.resolveOperationSecurity([{ typoScheme: [] }]).auth).toEqual({ kind: 'none' });
    expect(sec.getDroppedSchemes().get('typoScheme')).toBe(1);
    expect(sec.resolveOperationSecurity('not-an-array')).toEqual({
      auth: { kind: 'inherit' },
      extraCredentials: []
    });
    const bigRes = sec.resolveOperationSecurity([bigReq]);
    expect(bigRes.extraCredentials).toHaveLength(19);
    expect(sec.getDroppedSchemes().get('k24')).toBe(1);

    const headers = [{ id: 'h0', name: 'x-k-1', value: 'existing' }];
    const extraResult = appendExtraSecurityCredentials(
      headers,
      [],
      bigRes.extraCredentials,
      p => p,
      2
    );
    expect(extraResult.added).toBe(2);
    expect(extraResult.skipped).toBe(16);
  });
});
