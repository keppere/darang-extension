import { describe, it, expect, vi } from 'vitest';
import type { RedisClientOptions } from 'redis';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { RedisAdapter } from './RedisAdapter';
import type { ManagedRedisClient } from './RedisAdapter.core';

interface FakeClient extends ManagedRedisClient {
  readonly options: RedisClientOptions;
  closed: boolean;
  destroyed: boolean;
  /** The server closes the socket: node-redis then stays closed for good (`reconnectStrategy: false`). */
  drop(): void;
}

interface FakeBehavior {
  connectError?: (options: RedisClientOptions) => Error | undefined;
  infoServer?: string;
  infoKeyspace?: string;
  configGetReply?: unknown;
  configGetError?: Error;
  closeError?: Error;
  /** The server accepts the connection and closes it at once. */
  closesAtOnce?: boolean;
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
        open = !behavior.closesAtOnce;
      },
      drop() {
        open = false;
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
  it('says what to change when a connect fails', async () => {
    const failing = (message: string) =>
      new RedisAdapter(createFakeFactory({ connectError: () => new Error(message) }).factory);
    await expect(
      failing('NOAUTH HELLO must be called with the client already authenticated').connect(
        baseConfig,
        ''
      )
    ).rejects.toMatchObject({ code: 'NOAUTH', message: 'This server needs a password.' });
  });

  it.each([
    ['standalone', undefined],
    ['cluster', 'Choose the Cluster mode'],
    ['sentinel', 'Choose the Sentinel mode']
  ])('notes the mode that fits a server in %s mode', async (mode, words) => {
    const { factory } = createFakeFactory({
      infoServer: `# Server\r\nredis_version:8.12.2\r\nredis_mode:${mode}\r\n`
    });
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, 'pw');
    const note = await adapter.getConnectionNote();
    if (words === undefined) expect(note).toBeUndefined();
    else expect(note).toContain(words);
    await adapter.disconnect();
  });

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

  it('opens a dropped connection again on the next use, in every role', async () => {
    const { factory, created } = createFakeFactory();
    const adapter = new RedisAdapter(factory);
    await adapter.connect({ ...baseConfig, database: 'db3' }, 'pw');
    const browser = await adapter.getMetadataClient(5);
    const console1 = await adapter.getConsoleClient('tab-1', 5);

    for (const client of created) client.drop();

    expect(await adapter.ping()).toBe(true);
    const [primary] = created.slice(-1);
    expect(primary.options).toMatchObject({ database: 3, password: 'pw' });
    const reopened = await adapter.getMetadataClient(5);
    expect(reopened).not.toBe(browser);
    expect(reopened.isOpen).toBe(true);
    expect((await adapter.getConsoleClient('tab-1', 5)).isOpen).toBe(true);
    expect(console1.isOpen).toBe(false);
    expect((await adapter.acquireEditClient(3)).isOpen).toBe(true);
    expect(adapter.getTrackedClientCount()).toBe(4);
    await adapter.disconnect();
    expect(created.some(c => c.isOpen)).toBe(false);
  });

  it('opens the primary once for requests that arrive together after a drop', async () => {
    const { factory, created } = createFakeFactory();
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');
    created[0].drop();

    await Promise.all([adapter.ping(), adapter.getDatabases(), adapter.getMetadataClient(0)]);

    expect(created).toHaveLength(2);
    await adapter.disconnect();
  });

  it('keeps one client for requests that open the same database together', async () => {
    const { factory, created } = createFakeFactory();
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    const [one, two] = await Promise.all([
      adapter.getMetadataClient(5),
      adapter.getMetadataClient(5)
    ]);

    expect(one).toBe(two);
    expect(created.filter(c => c.isOpen)).toHaveLength(2);
    await adapter.disconnect();
  });

  it('says why while the server is down, and works again once it is back', async () => {
    let down = false;
    const { factory, created } = createFakeFactory({
      connectError: () =>
        down
          ? Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), {
              code: 'ECONNREFUSED'
            })
          : undefined
    });
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');
    down = true;
    created[0].drop();

    await expect(adapter.ping()).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await expect(adapter.getMetadataClient(1)).rejects.toMatchObject({ code: 'ECONNREFUSED' });

    down = false;
    expect(await adapter.ping()).toBe(true);
    await adapter.disconnect();
  });

  it('gives up on a server that closes every new connection at once', async () => {
    const behavior: FakeBehavior = {};
    const { factory, created } = createFakeFactory(behavior);
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');
    behavior.closesAtOnce = true;
    created[0].drop();

    await expect(adapter.ping()).rejects.toMatchObject({ code: 'REDIS_NOT_CONNECTED' });
    expect(created).toHaveLength(4);
    await adapter.disconnect();
  });

  it('reads the version again after a drop: the server may have been upgraded', async () => {
    const behavior: FakeBehavior = {
      infoServer: '# Server\r\nredis_version:7.4.0\r\n'
    };
    const { factory, created } = createFakeFactory(behavior);
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');
    expect(await adapter.getVersion()).toBe('Redis 7.4.0');

    behavior.infoServer = '# Server\r\nredis_version:8.12.2\r\n';
    created[0].drop();
    await adapter.ping();

    expect(await adapter.getVersion()).toBe('Redis 8.12.2');
    await adapter.disconnect();
  });

  it('does not open a connection again once it was closed on purpose', async () => {
    const { factory, created } = createFakeFactory();
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');
    created[0].drop();
    const late = adapter.getMetadataClient(0);
    const refused = expect(late).rejects.toMatchObject({ code: 'REDIS_NOT_CONNECTED' });
    await adapter.disconnect();
    await refused;

    expect(created.some(c => c.isOpen)).toBe(false);
    await expect(adapter.getMetadataClient(0)).rejects.toMatchObject({
      code: 'REDIS_NOT_CONNECTED'
    });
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
