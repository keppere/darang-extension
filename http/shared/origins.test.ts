import { describe, expect, it } from 'vitest';
import {
  allowedOriginsOf,
  filesNeedApproval,
  isSafeSignInAddress,
  originOf,
  secretsToApprove
} from './origins';

const environment = (baseUrl: string, variables: Record<string, string> = {}) => ({
  baseUrl,
  variables: Object.entries(variables).map(([name, value]) => ({ id: name, name, value })),
  secrets: [],
  allowedOrigins: ['https://Login.test/path', 'ftp://x.test', 'nonsense']
});

describe('origins', () => {
  it('compares scheme, host and port', () => {
    expect(originOf('HTTPS://API.test:443/x')).toBe('https://api.test');
    expect(originOf('https://api.test:8443')).not.toBe(originOf('https://api.test'));
    expect(originOf('http://api.test')).not.toBe(originOf('https://api.test'));
    expect(originOf('file:///x')).toBeUndefined();
  });

  it('allows the base URL and the listed origins', () => {
    const origins = allowedOriginsOf(environment('https://{{host}}/v1', { host: 'api.test' }));
    expect([...origins]).toEqual(['https://api.test', 'https://login.test']);
  });

  it('does not take the base URL from a variable the environment lacks', () => {
    expect([...allowedOriginsOf(environment('https://{{host}}'))]).toEqual(['https://login.test']);
    expect([...allowedOriginsOf(environment(''))]).toEqual(['https://login.test']);
  });

  it('allows no base URL that a request could not use', () => {
    const nested = environment('{{root}}', { root: 'https://api.test/v1' });
    expect([...allowedOriginsOf(nested)]).toEqual(['https://login.test']);
    const stray = environment('', { baseUrl: 'https://api.test' });
    expect([...allowedOriginsOf(stray)]).toEqual(['https://login.test']);
  });

  it('asks per secret and origin', () => {
    const trust = {
      allowedOrigins: new Set(['https://api.test']),
      approvals: [{ origin: 'https://b.test', secrets: ['a'] }]
    };
    expect(secretsToApprove('https://api.test', ['a', 'b'], trust)).toEqual([]);
    expect(secretsToApprove('https://b.test', ['a', 'b'], trust)).toEqual(['b']);
    expect(secretsToApprove('https://api.test.evil.test', ['a'], trust)).toEqual(['a']);
    expect(filesNeedApproval('https://b.test', trust)).toBe(true);
  });

  it('opens only web addresses to sign in', () => {
    const safe = ['https://login.test/a', 'http://127.0.0.1:8080/a', 'http://localhost/a'];
    const unsafe = [
      'http://login.test/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'vscode://x',
      'https://u:p@login.test/',
      'http://127.0.0.1.evil.test/',
      '/a',
      ''
    ];
    expect(safe.filter(isSafeSignInAddress)).toEqual(safe);
    expect(unsafe.filter(isSafeSignInAddress)).toEqual([]);
  });
});
