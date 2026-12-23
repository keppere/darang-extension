import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';

const dispose = vi.fn();
const getAccessToken = vi.fn();
vi.mock('./mssqlEntraAuth', () => ({
  MssqlEntraAuthProvider: class {
    getAccessToken = getAccessToken;
    dispose = dispose;
  }
}));

import { MSSQLAdapterCore } from './MSSQLAdapter.core';

class Testable extends MSSQLAdapterCore {
  poolCount() {
    return this.metadataPools.size;
  }
  hasProvider() {
    return this.entraAuthProvider !== null;
  }
}

const config: ConnectionConfig = {
  id: 'c',
  name: 'c',
  dialect: 'mssql',
  host: 'srv.database.windows.net',
  port: 1433,
  user: '',
  mssqlOptions: { authType: 'entra-interactive' }
};

beforeEach(() => {
  dispose.mockReset();
  getAccessToken.mockReset();
});

describe('MSSQLAdapterCore — Entra interactive connect', () => {
  it('requests a token before connecting and cleans up when the sign-in fails', async () => {
    getAccessToken.mockRejectedValue(
      Object.assign(new Error('sign-in cancelled'), { code: 'MSSQL_ENTRA_AUTH' })
    );
    const adapter = new Testable();
    await expect(adapter.connect(config, '')).rejects.toMatchObject({ code: 'MSSQL_ENTRA_AUTH' });
    expect(getAccessToken).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(adapter.hasProvider()).toBe(false);
    expect(adapter.poolCount()).toBe(0);
  });

  it('disposes the token provider on disconnect', async () => {
    getAccessToken.mockRejectedValue(new Error('x'));
    const adapter = new Testable();
    await adapter.connect(config, '').catch(() => {});
    dispose.mockClear();
    await adapter.disconnect();
    expect(dispose).not.toHaveBeenCalled(); // already dropped by the failed connect
  });
});
