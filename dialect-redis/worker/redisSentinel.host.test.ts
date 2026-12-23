import { describe, it, expect } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { buildRedisSentinelSettings } from './redisSentinel';

const config: ConnectionConfig = {
  id: 's',
  name: 'S',
  dialect: 'redis',
  host: ' s1.internal ',
  port: 26380,
  user: 'app',
  redisOptions: {
    mode: 'sentinel',
    sentinelMasterName: ' mymaster ',
    sentinelNodes: 's2.internal, s3.internal:26381',
    sentinelUser: 'watcher',
    sentinelPassword: 'sp',
    addressMap: '10.0.0.10:6379=127.0.0.1:16380'
  }
};

describe('buildRedisSentinelSettings', () => {
  it('seeds every sentinel node, gives the watcher only the Sentinel login and keeps the scan off (rule 5a)', () => {
    const { masterName, options } = buildRedisSentinelSettings(config);
    expect(masterName).toBe('mymaster');
    expect(options).toMatchObject({
      name: 'mymaster',
      sentinelRootNodes: [
        { host: 's1.internal', port: 26380 },
        { host: 's2.internal', port: 26379 },
        { host: 's3.internal', port: 26381 }
      ],
      sentinelClientOptions: { username: 'watcher', password: 'sp' },
      scanInterval: 0,
      // The watcher never connects to the data nodes, so the data login never reaches it.
      masterPoolSize: 0
    });
    expect(options.nodeClientOptions).not.toHaveProperty('password');
    expect(options.nodeClientOptions).not.toHaveProperty('username');
  });

  it('unwraps a bracketed IPv6 Host', () => {
    const { options } = buildRedisSentinelSettings({ ...config, host: '[::1]' });
    expect(options.sentinelRootNodes[0]).toEqual({ host: '::1', port: 26380 });
  });

  it('maps announced addresses through a lookup createSentinel calls with host:port', () => {
    const { options } = buildRedisSentinelSettings({
      ...config,
      redisOptions: {
        ...config.redisOptions,
        addressMap: '10.0.0.10:6379=127.0.0.1:16380, [fd00::5]:6379=127.0.0.1:16382'
      }
    });
    const lookup = options.nodeAddressMap as (address: string) => unknown;
    expect(lookup('10.0.0.10:6379')).toEqual({ host: '127.0.0.1', port: 16380 });
    expect(lookup('10.0.0.11:6379')).toBeUndefined();
    // createSentinel joins an IPv6 host unbracketed; a seed typed bracketed arrives bracketed.
    expect(lookup('fd00::5:6379')).toEqual({ host: '127.0.0.1', port: 16382 });
    expect(lookup('[fd00::5]:6379')).toEqual({ host: '127.0.0.1', port: 16382 });
  });

  it('keeps TLS material on the shared socket but leaves each node its own address and TLS name', () => {
    const tlsConfig: ConnectionConfig = {
      ...config,
      host: 'sentinel.example.com',
      sslConfig: { mode: 'verify-full', caCertPath: '/ca.pem' }
    };
    const { options } = buildRedisSentinelSettings(tlsConfig, () => Buffer.from('CA'));
    const socket = options.sentinelClientOptions?.socket as Record<string, unknown>;
    expect(socket).toMatchObject({ tls: true, rejectUnauthorized: true, ca: Buffer.from('CA') });
    expect(socket).not.toHaveProperty('host');
    expect(socket).not.toHaveProperty('port');
    expect(socket).not.toHaveProperty('servername');
    // Separate copies: createSentinel spreads each per node, and neither may change the other.
    expect(options.nodeClientOptions?.socket).toEqual(socket);
    expect(options.nodeClientOptions?.socket).not.toBe(socket);
  });

  it('omits the logins that are empty', () => {
    const { options } = buildRedisSentinelSettings({
      ...config,
      user: '',
      redisOptions: { mode: 'sentinel', sentinelMasterName: 'm' }
    });
    expect(options.sentinelClientOptions).not.toHaveProperty('password');
    expect(options.sentinelClientOptions).not.toHaveProperty('username');
  });

  it('throws REDIS_CONFIG for a bad sentinel node or address map entry', () => {
    const bad = (redisOptions: ConnectionConfig['redisOptions']) => () =>
      buildRedisSentinelSettings({ ...config, redisOptions });
    expect(bad({ mode: 'sentinel', sentinelMasterName: 'm', sentinelNodes: 'a:b' })).toThrow(
      expect.objectContaining({ code: 'REDIS_CONFIG' })
    );
    expect(bad({ mode: 'sentinel', sentinelMasterName: 'm', addressMap: 'nonsense' })).toThrow(
      expect.objectContaining({ code: 'REDIS_CONFIG' })
    );
  });
});
