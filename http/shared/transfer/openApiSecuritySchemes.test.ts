import { describe, expect, it } from 'vitest';
import { createRefResolver } from './openApiRefs';
import {
  collectRequestedScopes,
  joinBoundedScopes,
  parseAllSecuritySchemes
} from './openApiSecuritySchemes';

describe('openApiSecuritySchemes', () => {
  it('parses supported and unsupported schemes and collects bounded OAuth2 scopes', () => {
    const root: Record<string, unknown> = {
      components: {
        securitySchemes: {
          bearer: { type: 'http', scheme: 'bearer' },
          digest: { type: 'http', scheme: 'digest' },
          cookieKey: { type: 'apiKey', in: 'cookie', name: 'sid' },
          implicitOAuth: {
            type: 'oauth2',
            flows: { implicit: { authorizationUrl: 'https://auth.example.test', scopes: {} } }
          }
        }
      }
    };
    const parsed = parseAllSecuritySchemes(root, createRefResolver(root));
    expect(parsed.get('bearer')).toEqual({ kind: 'bearer', key: 'bearer' });
    expect(parsed.get('digest')).toEqual({ kind: 'unsupported', label: 'http digest' });
    expect(parsed.get('cookieKey')).toEqual({ kind: 'unsupported', label: 'apiKey (cookie)' });
    expect(parsed.get('implicitOAuth')).toEqual({
      kind: 'unsupported',
      label: 'oauth2 (implicit)'
    });

    const scopes = new Map<string, string[]>();
    collectRequestedScopes([{ oauth: ['read', 'write', 'read'] }], scopes);
    expect(joinBoundedScopes(scopes.get('oauth') ?? [])).toBe('read write');
  });
});
