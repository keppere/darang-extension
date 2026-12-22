import { describe, it, expect, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { buildRedisClientOptions, resolveRedisTlsMode } from './redisSocketOptions';

const baseConfig: ConnectionConfig = {
  id: 'c1',
  name: 'Local Redis',
  dialect: 'redis',
  host: 'redis.example.com',
  port: 6379,
  user: ''
};

describe('resolveRedisTlsMode', () => {
  it('defaults legacy ssl:true to verify-full and plain connections to disable', () => {
    expect(resolveRedisTlsMode(baseConfig)).toBe('disable');
    expect(resolveRedisTlsMode({ ...baseConfig, ssl: true })).toBe('verify-full');
    expect(resolveRedisTlsMode({ ...baseConfig, sslConfig: { mode: 'require' } })).toBe('require');
    expect(resolveRedisTlsMode({ ...baseConfig, sslConfig: { mode: 'verify-ca' } })).toBe(
      'verify-ca'
    );
  });
});

describe('buildRedisClientOptions', () => {
  it('builds plain TCP options with RESP3 + unstableResp3 and parsed db index', () => {
    const opts = buildRedisClientOptions(
      { ...baseConfig, database: 'db3', user: 'alice', connectTimeoutSec: 5 },
      'pw',
      { resp: 3 }
    );
    expect(opts.RESP).toBe(3);
    expect(opts.unstableResp3).toBe(true);
    expect(opts.database).toBe(3);
    expect(opts.username).toBe('alice');
    expect(opts.password).toBe('pw');
    expect(opts.socket).toEqual({
      tls: false,
      host: 'redis.example.com',
      port: 6379,
      connectTimeout: 5000,
      reconnectStrategy: false
    });
  });

  it('honours tunnelSocketPath for plain Unix socket connections', () => {
    const opts = buildRedisClientOptions(
      { ...baseConfig, tunnelSocketPath: '/tmp/darang-tunnel.sock' },
      '',
      { resp: 2 }
    );
    expect(opts.RESP).toBe(2);
    expect(opts.unstableResp3).toBeUndefined();
    expect(opts.username).toBeUndefined();
    expect(opts.password).toBeUndefined();
    expect(opts.socket).toEqual({
      tls: false,
      path: '/tmp/darang-tunnel.sock',
      connectTimeout: 10000,
      reconnectStrategy: false
    });
  });

  it('builds TLS verify-full over tunnelSocketPath using tlsServername for SNI and reads certs', () => {
    const readFile = vi.fn((p: string) => Buffer.from(`pem:${p}`));
    const opts = buildRedisClientOptions(
      {
        ...baseConfig,
        host: '127.0.0.1',
        tlsServername: 'prod.redis.internal',
        tunnelSocketPath: '/tmp/darang-tls.sock',
        sslConfig: {
          mode: 'verify-full',
          caCertPath: '/ca.pem',
          clientCertPath: '/cert.pem',
          clientKeyPath: '/key.pem'
        }
      },
      'pw',
      { resp: 3, readFile }
    );
    const sock = opts.socket as Record<string, unknown>;
    expect(sock.tls).toBe(true);
    expect(sock.path).toBe('/tmp/darang-tls.sock');
    expect(sock.host).toBeUndefined();
    expect(sock.servername).toBe('prod.redis.internal');
    expect(sock.rejectUnauthorized).toBe(true);
    expect(sock.ca).toEqual(Buffer.from('pem:/ca.pem'));
    expect(sock.cert).toEqual(Buffer.from('pem:/cert.pem'));
    expect(sock.key).toEqual(Buffer.from('pem:/key.pem'));
    expect(readFile).toHaveBeenCalledTimes(3);
  });

  it('disables hostname check for verify-ca and skips cert verification for require', () => {
    const caOpts = buildRedisClientOptions(
      { ...baseConfig, sslConfig: { mode: 'verify-ca' } },
      '',
      { resp: 3 }
    );
    const caSock = caOpts.socket as Record<string, unknown>;
    expect(caSock.rejectUnauthorized).toBe(true);
    expect(typeof caSock.checkServerIdentity).toBe('function');
    expect((caSock.checkServerIdentity as () => unknown)()).toBeUndefined();

    const reqOpts = buildRedisClientOptions({ ...baseConfig, sslConfig: { mode: 'require' } }, '', {
      resp: 3
    });
    const reqSock = reqOpts.socket as Record<string, unknown>;
    expect(reqSock.rejectUnauthorized).toBe(false);
  });
});
