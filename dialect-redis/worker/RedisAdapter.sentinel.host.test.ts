import { EventEmitter } from 'node:events';
import { describe, it, expect, vi } from 'vitest';
import type { RedisClientOptions } from 'redis';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { RedisAdapter } from './RedisAdapter';
import type { ManagedRedisClient } from './RedisAdapter.core';
import type { RedisSentinelOptions, RedisSentinelWatcher } from './redisSentinel';

/** A client that records where it points; `down` addresses refuse to connect. */
function clientFactory(down = new Set<string>()) {
  const created: Array<
    ManagedRedisClient & { address: string; destroyed: boolean; options: RedisClientOptions }
  > = [];
  const make = (options: RedisClientOptions) => {
    const socket = options.socket as { host: string; port: number };
    const address = `${socket.host}:${socket.port}`;
    let open = false;
    const client = {
      address,
      options,
      destroyed: false,
      get isOpen() {
        return open;
      },
      connect: async () => {
        if (down.has(address)) throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
        open = true;
      },
      close: async () => {
        open = false;
      },
      destroy: () => {
        open = false;
        client.destroyed = true;
      },
      ping: async () => 'PONG',
      info: async () => '# Server\r\nredis_version:8.12.2\r\n',
      sendCommand: async () => 'OK',
      subscribe: async () => undefined,
      unsubscribe: async () => undefined,
      pSubscribe: async () => undefined,
      pUnsubscribe: async () => undefined,
      sSubscribe: async () => undefined,
      sUnsubscribe: async () => undefined,
      duplicate: (overrides?: { database?: number }) => make({ ...options, ...overrides }),
      on: vi.fn()
    };
    created.push(client);
    return client;
  };
  return { make, created };
}

/** A watcher that reports `announced` as the master on connect, and on `failover(node)` afterwards. */
class FakeWatcher extends EventEmitter implements RedisSentinelWatcher {
  closed = false;
  constructor(
    readonly options: RedisSentinelOptions,
    private readonly announced: { host: string; port: number } | Error
  ) {
    super();
  }
  async connect() {
    if (this.announced instanceof Error) {
      this.emit('error', this.announced);
      throw new Error('None of the sentinels are available');
    }
    this.emit('topology-change', { type: 'MASTER_CHANGE', node: this.announced });
  }
  failover(node: { host: string; port: number }) {
    this.emit('topology-change', { type: 'MASTER_CHANGE', node });
  }
  async close() {
    this.closed = true;
  }
  async destroy() {
    this.closed = true;
  }
}

const sentinelConfig: ConnectionConfig = {
  id: 'redis-s',
  name: 'Sentinel',
  dialect: 'redis',
  host: '127.0.0.1',
  port: 26380,
  user: '',
  redisOptions: {
    mode: 'sentinel',
    sentinelMasterName: 'mymaster',
    sentinelPassword: 'sentinel-secret',
    addressMap: '10.0.0.10:6379=127.0.0.1:16380\n10.0.0.11:6379=127.0.0.1:16381'
  }
};

function setup(
  announced: { host: string; port: number } | Error = { host: '10.0.0.10', port: 6379 }
) {
  const clients = clientFactory();
  const watchers: FakeWatcher[] = [];
  const adapter = new RedisAdapter(clients.make, options => {
    const watcher = new FakeWatcher(options, announced);
    watchers.push(watcher);
    return watcher;
  });
  return { adapter, clients, watchers };
}

describe('RedisAdapter Sentinel mode', () => {
  it('connects every client to the mapped master and names it in the version and the test note', async () => {
    const { adapter, clients, watchers } = setup();
    await adapter.connect(sentinelConfig, 'data-secret');

    expect(watchers[0].options).toMatchObject({
      name: 'mymaster',
      sentinelRootNodes: [{ host: '127.0.0.1', port: 26380 }],
      sentinelClientOptions: { password: 'sentinel-secret' },
      scanInterval: 0
    });
    expect(JSON.stringify(watchers[0].options)).not.toContain('data-secret');
    expect(clients.created.map(c => c.address)).toEqual(['127.0.0.1:16380']);
    await adapter.getConsoleClient('tab-1');
    expect(clients.created.map(c => c.address)).toEqual(['127.0.0.1:16380', '127.0.0.1:16380']);
    expect(await adapter.getVersion()).toBe('Redis 8.12.2 · mymaster at 127.0.0.1:16380');
    expect(await adapter.getConnectionNote()).toBe('Sentinel master mymaster at 127.0.0.1:16380.');
    await adapter.disconnect();
  });

  it('on a failover drops every client of the old master and reopens on the new one', async () => {
    const { adapter, clients, watchers } = setup();
    await adapter.connect(sentinelConfig, 'data-secret');
    const edit = await adapter.acquireEditClient();
    await adapter.getConsoleClient('tab-1');
    await adapter.openSubscriberClient('sub-1');
    const before = [...clients.created];

    watchers[0].failover({ host: '10.0.0.11', port: 6379 });

    expect(before.every(c => c.destroyed)).toBe(true);
    expect(edit.isOpen).toBe(false);
    expect(await adapter.ping()).toBe(true);
    const primary = clients.created.at(-1);
    expect(primary?.address).toBe('127.0.0.1:16381');
    expect((await adapter.acquireEditClient()).isOpen).toBe(true);
    expect(clients.created.at(-1)?.address).toBe('127.0.0.1:16381');
    expect(await adapter.getVersion()).toContain('mymaster at 127.0.0.1:16381');
    expect(adapter.getTrackedClientCount()).toBe(2);
    await adapter.disconnect();
  });

  it('catches up with a failover that lands while the first primary is connecting', async () => {
    const clients = clientFactory();
    let watcher: FakeWatcher | undefined;
    const adapter = new RedisAdapter(
      options => {
        const client = clients.make(options);
        if (clients.created.length === 1) {
          const connect = client.connect;
          client.connect = async () => {
            await connect();
            watcher?.failover({ host: '10.0.0.11', port: 6379 });
          };
        }
        return client;
      },
      options => (watcher = new FakeWatcher(options, { host: '10.0.0.10', port: 6379 }))
    );
    await adapter.connect(sentinelConfig, '');
    expect(await adapter.ping()).toBe(true);
    expect(clients.created[0].destroyed).toBe(true);
    expect(clients.created.at(-1)?.address).toBe('127.0.0.1:16381');
    expect(await adapter.getConnectionNote()).toBe('Sentinel master mymaster at 127.0.0.1:16381.');
    await adapter.disconnect();
  });

  it('opens a role client again when a failover lands while it connects', async () => {
    const { adapter, clients, watchers } = setup();
    await adapter.connect(sentinelConfig, '');
    const primary = clients.created[0];
    const duplicate = primary.duplicate;
    primary.duplicate = overrides => {
      const dup = duplicate(overrides);
      const connect = dup.connect;
      dup.connect = async () => {
        await connect();
        watchers[0].failover({ host: '10.0.0.11', port: 6379 });
      };
      return dup;
    };
    const edit = await adapter.acquireEditClient();
    expect(edit.isOpen).toBe(true);
    expect((edit as unknown as { address: string }).address).toBe('127.0.0.1:16381');
    expect(
      clients.created.filter(c => c.address === '127.0.0.1:16380').every(c => c.destroyed)
    ).toBe(true);
    expect(adapter.getTrackedClientCount()).toBe(2);
    await adapter.disconnect();
  });

  it('refuses a role client whose session was closed while it connected', async () => {
    const { adapter, clients } = setup();
    await adapter.connect(sentinelConfig, '');
    const primary = clients.created[0];
    const duplicate = primary.duplicate;
    primary.duplicate = overrides => {
      const dup = duplicate(overrides);
      const connect = dup.connect;
      dup.connect = async () => {
        await connect();
        await adapter.disconnect();
      };
      return dup;
    };
    await expect(adapter.getConsoleClient('tab-1')).rejects.toMatchObject({
      code: 'REDIS_NOT_CONNECTED'
    });
    expect(clients.created.at(-1)?.destroyed).toBe(true);
    expect(adapter.getTrackedClientCount()).toBe(0);
  });

  it('closes the watcher and the client when disconnected during a slow Sentinel connect', async () => {
    const clients = clientFactory();
    let release: () => void = () => undefined;
    let watcher: FakeWatcher | undefined;
    const adapter = new RedisAdapter(clients.make, options => {
      watcher = new FakeWatcher(options, { host: '10.0.0.10', port: 6379 });
      const connect = watcher.connect.bind(watcher);
      watcher.connect = async () => {
        await new Promise<void>(resolve => (release = resolve));
        await connect();
      };
      return watcher;
    });
    const connecting = adapter.connect(sentinelConfig, '');
    // Disconnect only once the watcher is connecting.
    while (!watcher) await Promise.resolve();
    await adapter.disconnect();
    release();
    await expect(connecting).rejects.toMatchObject({ code: 'REDIS_NOT_CONNECTED' });
    expect(watcher?.closed).toBe(true);
    expect(clients.created).toHaveLength(0);
    expect(adapter.getTrackedClientCount()).toBe(0);
  });

  it('verifies TLS against the announced master name when the address map rewrote it', async () => {
    const clients = clientFactory();
    const adapter = new RedisAdapter(
      clients.make,
      options => new FakeWatcher(options, { host: 'redis-0.internal', port: 6379 })
    );
    await adapter.connect(
      {
        ...sentinelConfig,
        sslConfig: { mode: 'verify-full' },
        redisOptions: {
          ...sentinelConfig.redisOptions,
          addressMap: 'redis-0.internal:6379=127.0.0.1:16380'
        }
      },
      ''
    );
    expect(clients.created[0].options.socket).toMatchObject({
      host: '127.0.0.1',
      port: 16380,
      servername: 'redis-0.internal'
    });
    await adapter.disconnect();
  });

  it('closes the watcher and every client on disconnect', async () => {
    const { adapter, watchers } = setup();
    await adapter.connect(sentinelConfig, '');
    await adapter.getMetadataClient(3);
    await adapter.disconnect();
    expect(watchers[0].closed).toBe(true);
    expect(adapter.getTrackedClientCount()).toBe(0);
    expect(await adapter.getConnectionNote()).toBeUndefined();
  });

  it('reports the cause the watcher saw, not its summary, and closes it', async () => {
    const wrongPass = Object.assign(new Error('WRONGPASS invalid username-password pair'), {});
    const { adapter, watchers } = setup(wrongPass);
    await expect(adapter.connect(sentinelConfig, '')).rejects.toMatchObject({ code: 'WRONGPASS' });
    expect(watchers[0].closed).toBe(true);

    const unknown = setup(new Error('ERR No such master with that name'));
    await expect(unknown.adapter.connect(sentinelConfig, '')).rejects.toMatchObject({
      code: 'REDIS_SENTINEL_MASTER',
      message: expect.stringContaining('"mymaster"')
    });
  });

  it.each([
    ['an SSH tunnel', { sshTunnel: { hostId: 'bastion' } }],
    [
      'a Kubernetes tunnel',
      {
        kubeTunnel: {
          clusterId: 'k',
          namespace: 'n',
          kind: 'service' as const,
          name: 's',
          port: 26379
        }
      }
    ],
    ['a tunnel socket', { tunnelSocketPath: '/tmp/t.sock' }]
  ])('refuses Sentinel mode through %s before opening anything', async (_label, tunnel) => {
    const { adapter, clients, watchers } = setup();
    await expect(adapter.connect({ ...sentinelConfig, ...tunnel }, '')).rejects.toMatchObject({
      code: 'REDIS_SENTINEL_TUNNEL'
    });
    expect(watchers).toHaveLength(0);
    expect(clients.created).toHaveLength(0);
  });

  it('refuses a missing master name with REDIS_CONFIG', async () => {
    const { adapter } = setup();
    await expect(
      adapter.connect({ ...sentinelConfig, redisOptions: { mode: 'sentinel' } }, '')
    ).rejects.toMatchObject({ code: 'REDIS_CONFIG' });
  });
});
