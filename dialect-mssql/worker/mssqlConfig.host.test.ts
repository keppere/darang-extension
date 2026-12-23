import { describe, it, expect } from 'vitest';
import * as net from 'net';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { buildTediousConfig, ENTRA_DEFAULT_CLIENT_ID } from './mssqlConfig';

describe('buildTediousConfig', () => {
  const baseConfig: ConnectionConfig = {
    id: 'test-mssql',
    name: 'MSSQL Test',
    dialect: 'mssql',
    host: '192.168.1.100',
    port: 1433,
    user: 'sa',
    database: 'master'
  };

  it('builds default SQL Server connection config', () => {
    const tediousCfg = buildTediousConfig(baseConfig, 'secret123');
    expect(tediousCfg.server).toBe('192.168.1.100');
    expect(tediousCfg.options?.port).toBe(1433);
    expect(tediousCfg.options?.database).toBe('master');
    expect(tediousCfg.options?.appName).toBe('Darang');
    expect(tediousCfg.options?.packetSize).toBe(4096);
    expect(tediousCfg.options?.enableArithAbort).toBe(true);
    expect(tediousCfg.options?.useColumnNames).toBe(false);
    expect(tediousCfg.options?.encrypt).toBe(false);
    expect(tediousCfg.options?.trustServerCertificate).toBe(true);
    expect(tediousCfg.authentication).toEqual({
      type: 'default',
      options: {
        userName: 'sa',
        password: 'secret123'
      }
    });
  });

  it('respects targetDatabase override over config.database', () => {
    const tediousCfg = buildTediousConfig(baseConfig, 'secret', 'custom_db');
    expect(tediousCfg.options?.database).toBe('custom_db');
  });

  it('omits default port 1433 when instanceName is specified without explicit port', () => {
    const cfg: ConnectionConfig = {
      ...baseConfig,
      port: undefined as unknown as number,
      mssqlOptions: { instanceName: 'SQLEXPRESS' }
    };
    const tediousCfg = buildTediousConfig(cfg, 'secret');
    expect(tediousCfg.options?.instanceName).toBe('SQLEXPRESS');
    expect(tediousCfg.options?.port).toBeUndefined();
  });

  it('reads host\\INSTANCE as a named instance and drops the form default port', () => {
    const tediousCfg = buildTediousConfig(
      { ...baseConfig, host: '127.0.0.1\\NOINSTANCE', port: 1433 },
      'secret'
    );
    expect(tediousCfg.server).toBe('127.0.0.1');
    expect(tediousCfg.options?.instanceName).toBe('NOINSTANCE');
    expect(tediousCfg.options?.port).toBeUndefined();
  });

  it('keeps an explicit non-default port alongside an instance so the conflict is reported', () => {
    const tediousCfg = buildTediousConfig(
      { ...baseConfig, port: 14330, mssqlOptions: { instanceName: 'SQLEXPRESS' } },
      'secret'
    );
    expect(tediousCfg.options?.port).toBe(14330);
  });

  describe('SSL / TLS configurations', () => {
    it('sets encrypt=false, trustServerCertificate=true on sslMode disable', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        sslConfig: { mode: 'disable' }
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.encrypt).toBe(false);
      expect(tediousCfg.options?.trustServerCertificate).toBe(true);
    });

    it('sets encrypt=true, trustServerCertificate=true on sslMode require', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        sslConfig: { mode: 'require' }
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.encrypt).toBe(true);
      expect(tediousCfg.options?.trustServerCertificate).toBe(true);
    });

    it('sets encrypt=true, trustServerCertificate=false on verify-ca and verify-full', () => {
      const cfgVerifyCa: ConnectionConfig = {
        ...baseConfig,
        sslConfig: { mode: 'verify-ca' }
      };
      expect(buildTediousConfig(cfgVerifyCa, 'p').options?.encrypt).toBe(true);
      expect(buildTediousConfig(cfgVerifyCa, 'p').options?.trustServerCertificate).toBe(false);

      const cfgVerifyFull: ConnectionConfig = {
        ...baseConfig,
        sslConfig: { mode: 'verify-full' }
      };
      expect(buildTediousConfig(cfgVerifyFull, 'p').options?.encrypt).toBe(true);
      expect(buildTediousConfig(cfgVerifyFull, 'p').options?.trustServerCertificate).toBe(false);
    });

    it('sets encrypt="strict" on strictTds', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        mssqlOptions: { strictTds: true }
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.encrypt).toBe('strict');
      expect(tediousCfg.options?.trustServerCertificate).toBe(false);
    });
  });

  describe('TLS SNI / serverName', () => {
    it('omits serverName when host is an IP address and tlsServername is unset', () => {
      const tediousCfg = buildTediousConfig(baseConfig, 'p');
      expect(tediousCfg.options?.serverName).toBeUndefined();
    });

    it('derives serverName from host when host is a hostname', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        host: 'mssql.database.azure.com'
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.serverName).toBe('mssql.database.azure.com');
    });

    it('does not throw on an empty host', () => {
      const tediousCfg = buildTediousConfig({ ...baseConfig, host: '' }, 'p');
      expect(tediousCfg.options?.serverName).toBeUndefined();
    });

    it('prioritizes tlsServername when provided', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        host: '127.0.0.1',
        tlsServername: 'sql.mycorp.internal'
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.serverName).toBe('sql.mycorp.internal');
    });
  });

  describe('Authentication options', () => {
    it('configures NTLM authentication with domain', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        user: 'jdoe',
        mssqlOptions: {
          authType: 'ntlm',
          domain: 'CORP'
        }
      };
      const tediousCfg = buildTediousConfig(cfg, 'winpass');
      expect(tediousCfg.authentication).toEqual({
        type: 'ntlm',
        options: {
          userName: 'jdoe',
          password: 'winpass',
          domain: 'CORP'
        }
      });
    });
  });

  describe('SSH tunnel socket connector', () => {
    it('provides connector function when tunnelSocketPath is present', async () => {
      const socketPath = `/tmp/darang-test-socket-${Date.now()}.sock`;
      const server = net.createServer();
      await new Promise<void>(resolve => server.listen(socketPath, resolve));

      try {
        const cfg: ConnectionConfig = {
          ...baseConfig,
          tunnelSocketPath: socketPath
        };

        const tediousCfg = buildTediousConfig(cfg, 'p');
        expect(typeof tediousCfg.options?.connector).toBe('function');

        const socketPromise = tediousCfg.options?.connector?.();
        expect(socketPromise).toBeInstanceOf(Promise);

        const sock = await socketPromise;
        expect(sock).toBeInstanceOf(net.Socket);
        sock?.destroy();
      } finally {
        server.close();
      }
    });
  });

  describe('Advanced options', () => {
    it('defaults readOnlyIntent, multiSubnetFailover, and requestTimeout to no-limit / false', () => {
      const tediousCfg = buildTediousConfig(baseConfig, 'p');
      expect(tediousCfg.options?.readOnlyIntent).toBe(false);
      expect(tediousCfg.options?.multiSubnetFailover).toBe(false);
      expect(tediousCfg.options?.requestTimeout).toBe(0);
    });

    it('forwards readOnlyIntent and multiSubnetFailover when enabled', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        mssqlOptions: {
          readOnlyIntent: true,
          multiSubnetFailover: true
        }
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.readOnlyIntent).toBe(true);
      expect(tediousCfg.options?.multiSubnetFailover).toBe(true);
    });

    it('converts requestTimeoutSec in seconds to requestTimeout in milliseconds', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        mssqlOptions: {
          requestTimeoutSec: 45
        }
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.requestTimeout).toBe(45000);
    });

    it('treats requestTimeoutSec=0 as 0 (no limit)', () => {
      const cfg: ConnectionConfig = {
        ...baseConfig,
        mssqlOptions: {
          requestTimeoutSec: 0
        }
      };
      const tediousCfg = buildTediousConfig(cfg, 'p');
      expect(tediousCfg.options?.requestTimeout).toBe(0);
    });
  });

  describe('Microsoft Entra ID authentication', () => {
    const entra = (mssqlOptions: ConnectionConfig['mssqlOptions']): ConnectionConfig => ({
      ...baseConfig,
      host: 'srv.database.windows.net',
      user: 'me@contoso.com',
      mssqlOptions
    });

    it('entra-password uses the AAD password type, a default client id and omits an empty tenant', () => {
      const cfg = buildTediousConfig(entra({ authType: 'entra-password', tenantId: ' ' }), 'pw');
      expect(cfg.authentication).toEqual({
        type: 'azure-active-directory-password',
        options: { userName: 'me@contoso.com', password: 'pw', clientId: ENTRA_DEFAULT_CLIENT_ID }
      });
    });

    it('entra-password passes through explicit tenant and client ids', () => {
      const cfg = buildTediousConfig(
        entra({ authType: 'entra-password', tenantId: 't-1', clientId: 'c-1' }),
        'pw'
      );
      expect(cfg.authentication).toMatchObject({
        options: { tenantId: 't-1', clientId: 'c-1' }
      });
    });

    it('entra-service-principal uses the client secret from the password slot', () => {
      const cfg = buildTediousConfig(
        entra({ authType: 'entra-service-principal', tenantId: 't-1', clientId: 'c-1' }),
        'the-secret'
      );
      expect(cfg.authentication).toEqual({
        type: 'azure-active-directory-service-principal-secret',
        options: { clientSecret: 'the-secret', clientId: 'c-1', tenantId: 't-1' }
      });
    });

    it('entra-service-principal without both ids throws a clear error', () => {
      expect(() =>
        buildTediousConfig(entra({ authType: 'entra-service-principal', clientId: 'c-1' }), 's')
      ).toThrow(/tenant ID and a client ID/);
    });

    it('entra-interactive needs a token and passes it as an access-token login', () => {
      expect(() => buildTediousConfig(entra({ authType: 'entra-interactive' }), '')).toThrow(
        /Access token is required/
      );
      const cfg = buildTediousConfig(
        entra({ authType: 'entra-interactive' }),
        '',
        undefined,
        'tok'
      );
      expect(cfg.authentication).toEqual({
        type: 'azure-active-directory-access-token',
        options: { token: 'tok' }
      });
    });

    it('forces encryption on even when TLS is set to disable', () => {
      const cfg = buildTediousConfig(
        { ...entra({ authType: 'entra-password' }), sslConfig: { mode: 'disable' } },
        'pw'
      );
      expect(cfg.options?.encrypt).toBe(true);
    });
  });
});
