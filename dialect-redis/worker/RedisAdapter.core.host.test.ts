import { describe, it, expect, vi } from 'vitest';
import type { RedisClientOptions } from 'redis';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { RedisAdapter } from './RedisAdapter';
import type { ManagedRedisClient } from './RedisAdapter.core';

interface FakeClient extends ManagedRedisClient {
  readonly options: RedisClientOptions;
  closed: boolean;
  destroyed: boolean;
}

interface FakeBehavior {
  connectError?: (options: RedisClientOptions) => Error | undefined;
  infoServer?: string;
  infoKeyspace?: string;
  configGetReply?: unknown;
  configGetError?: Error;
  closeError?: Error;
}

function createFakeFactory(behavior: FakeBehavior = {}) {
  const created: FakeClient[] = [];

  const makeClient = (options: RedisClientOptions): FakeClient => {
    let open = false;
    const client: FakeClient = {
      options,
      closed: false,
      destroyed: false,
      get isOpen() {
        return open;
      },
      async connect() {
        const err = behavior.connectError?.(options);
        if (err) throw err;
        open = true;
      },
      async close() {
        if (behavior.closeError) throw behavior.closeError;
        open = false;
        client.closed = true;
      },
      destroy() {
        open = false;
        client.destroyed = true;
      },
      async ping() {
        return 'PONG';
      },
      async info(section?: string) {
        if (section === 'keyspace') return behavior.infoKeyspace ?? '# Keyspace\r\ndb0:keys=1\r\n';
        return behavior.infoServer ?? '# Server\r\nredis_version:8.12.2\r\n';
      },
      async sendCommand(args) {
        if (args[0] === 'CONFIG' && args[1] === 'GET' && args[2] === 'databases') {
          if (behavior.configGetError) throw behavior.configGetError;
          return behavior.configGetReply ?? { databases: '16' };
        }
        return 'OK';
      },
      subscribe: async () => undefined,
      unsubscribe: async () => undefined,
      pSubscribe: async () => undefined,
      pUnsubscribe: async () => undefined,
      sSubscribe: async () => undefined,
      sUnsubscribe: async () => undefined,
      duplicate(overrides) {
        return makeClient({ ...options, ...overrides });
      },
      on: vi.fn()
    };
    created.push(client);
    return client;
  };

  return { factory: makeClient, created };
}

const baseConfig: ConnectionConfig = {
  id: 'redis-1',
  name: 'Local Redis',
  dialect: 'redis',
  host: '127.0.0.1',
  port: 6379,
  user: ''
};

describe('RedisAdapter (unit)', () => {
  it('connects with RESP3, reports server_name-first version, lists databases, and closes all D3a clients', async () => {
    const { factory, created } = createFakeFactory({
      infoServer:
        '# Server\r\nserver_name:valkey\r\nredis_version:7.2.4\r\nvalkey_version:8.1.13\r\n',
      configGetReply: { databases: '4' }
    });
    const adapter = new RedisAdapter(factory);

    await adapter.connect(baseConfig, 'pw');
    expect(adapter.getRespVersion()).toBe(3);
    expect(await adapter.ping()).toBe(true);
    expect(await adapter.getVersion()).toBe('Valkey 8.1.13');
    expect(await adapter.getDatabases()).toEqual(['db0', 'db1', 'db2', 'db3']);

    // Open one client in every D3a role
    const db2Meta = await adapter.getMetadataClient(2);
    const console1 = await adapter.getConsoleClient('tab-1', 0);
    const edit1 = await adapter.acquireEditClient(0);
    const sub1 = await adapter.openSubscriberClient('pubsub-1');
    expect(db2Meta).toBeDefined();
    expect(console1).toBeDefined();
    expect(edit1).toBeDefined();
    expect(sub1).toBeDefined();
    expect(adapter.getTrackedClientCount()).toBe(5);

    // Individual release works and drops tracked count
    await adapter.releaseSession('tab-1');
    expect(adapter.getTrackedClientCount()).toBe(4);

    // Disconnect closes every remaining client cleanly
    await adapter.disconnect();
    expect(await adapter.ping()).toBe(false);
    expect(adapter.getTrackedClientCount()).toBe(0);
    expect(created.every(c => c.closed || c.destroyed)).toBe(true);
  });

  it('falls back to RESP2 when HELLO 3 is unsupported', async () => {
    const { factory, created } = createFakeFactory({
      connectError: opts =>
        opts.RESP === 3 ? new Error("ERR unknown command 'HELLO'") : undefined,
      configGetReply: ['databases', '2']
    });
    const adapter = new RedisAdapter(factory);

    await adapter.connect(baseConfig, '');
    expect(adapter.getRespVersion()).toBe(2);
    expect(created).toHaveLength(2);
    expect(created[0].destroyed).toBe(true);
    expect(await adapter.getDatabases()).toEqual(['db0', 'db1']);
    await adapter.disconnect();
  });

  it('falls back to INFO keyspace when CONFIG GET databases fails with NOPERM', async () => {
    const { factory } = createFakeFactory({
      configGetError: new Error(
        "NOPERM User restricted has no permissions to run the 'config|get' command"
      ),
      infoKeyspace: '# Keyspace\r\ndb0:keys=2,expires=0\r\ndb3:keys=1,expires=0\r\n'
    });
    const adapter = new RedisAdapter(factory);

    await adapter.connect({ ...baseConfig, database: 'db5' }, 'pw');
    expect(await adapter.getDatabases()).toEqual(['db0', 'db3', 'db5']);
    await adapter.disconnect();
  });

  it('attaches Redis protocol error codes on connect failure and cleans up the client', async () => {
    const { factory, created } = createFakeFactory({
      connectError: () => new Error('WRONGPASS invalid username-password pair or user is disabled.')
    });
    const adapter = new RedisAdapter(factory);

    await expect(adapter.connect(baseConfig, 'bad')).rejects.toMatchObject({
      code: 'WRONGPASS'
    });
    expect(created[0].destroyed).toBe(true);
    expect(adapter.getTrackedClientCount()).toBe(0);
  });

  it('returns empty relational catalogs and throws REDIS_UNSUPPORTED on SQL operations', async () => {
    const { factory } = createFakeFactory();
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    expect(await adapter.getTables('db0')).toEqual([]);
    expect(await adapter.getTriggers('db0')).toEqual([]);
    expect(await adapter.getEvents('db0')).toEqual([]);
    await expect(adapter.updateRow()).rejects.toMatchObject({ code: 'REDIS_UNSUPPORTED' });
    await expect(adapter.beginTransaction()).rejects.toMatchObject({ code: 'REDIS_UNSUPPORTED' });
    await adapter.disconnect();
  });
});
