import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';

const getToken = vi.fn();
const ctor = vi.fn();
vi.mock('@azure/identity', () => ({
  InteractiveBrowserCredential: class {
    constructor(opts: unknown) {
      ctor(opts);
    }
    getToken = getToken;
  }
}));

import { MssqlEntraAuthProvider, formatEntraAuthError } from './mssqlEntraAuth';

const config = (opts: ConnectionConfig['mssqlOptions'] = {}): ConnectionConfig => ({
  id: 'c',
  name: 'c',
  dialect: 'mssql',
  host: 'h',
  port: 1433,
  user: '',
  mssqlOptions: { authType: 'entra-interactive', ...opts }
});

beforeEach(() => {
  getToken.mockReset();
  ctor.mockReset();
});

describe('MssqlEntraAuthProvider', () => {
  it('passes tenant/client ids, never a token cache persistence option', () => {
    new MssqlEntraAuthProvider(config({ tenantId: ' t ', clientId: 'c' }));
    expect(ctor).toHaveBeenCalledWith({ tenantId: 't', clientId: 'c' });
  });

  it('omits empty ids', () => {
    new MssqlEntraAuthProvider(config({ tenantId: '', clientId: ' ' }));
    expect(ctor).toHaveBeenCalledWith({});
  });

  it('shares one in-flight sign-in between concurrent callers', async () => {
    let resolve!: (v: { token: string }) => void;
    getToken.mockReturnValue(new Promise(r => (resolve = r)));
    const p = new MssqlEntraAuthProvider(config());
    const calls = [p.getAccessToken(), p.getAccessToken(), p.getAccessToken()];
    resolve({ token: 'tok' });
    expect(await Promise.all(calls)).toEqual(['tok', 'tok', 'tok']);
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(getToken).toHaveBeenCalledWith('https://database.windows.net/.default');
  });

  it('asks the credential again for each later call (silent refresh lives in the library)', async () => {
    getToken.mockResolvedValueOnce({ token: 'a' }).mockResolvedValueOnce({ token: 'b' });
    const p = new MssqlEntraAuthProvider(config());
    expect(await p.getAccessToken()).toBe('a');
    expect(await p.getAccessToken()).toBe('b');
  });

  it('maps a failure to MSSQL_ENTRA_AUTH without leaking a token', async () => {
    getToken.mockRejectedValue(new Error('bad eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl response'));
    const p = new MssqlEntraAuthProvider(config());
    const err = await p.getAccessToken().catch(e => e);
    expect(err.code).toBe('MSSQL_ENTRA_AUTH');
    expect(err.message).not.toContain('eyJhbGciOi');
    // a failed prompt does not poison the next attempt
    getToken.mockResolvedValue({ token: 'ok' });
    expect(await p.getAccessToken()).toBe('ok');
  });

  it('refuses after dispose', async () => {
    const p = new MssqlEntraAuthProvider(config());
    p.dispose();
    await expect(p.getAccessToken()).rejects.toMatchObject({ code: 'MSSQL_ENTRA_AUTH' });
  });
});

describe('formatEntraAuthError', () => {
  it.each([
    ['User canceled the authentication', /cancelled/],
    ['request timed out', /timed out/],
    ['AADSTS65001: consent_required', /consent/]
  ])('reads %s', (msg, re) => {
    const e = formatEntraAuthError(new Error(msg));
    expect(e.message).toMatch(re);
    expect(e.code).toBe('MSSQL_ENTRA_AUTH');
  });
});
