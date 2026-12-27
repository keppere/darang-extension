import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as tls from 'node:tls';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { RedisAdapter } from './RedisAdapter';
import { sendBinarySafe } from './redisCommand';
import { replyBytes, replyText } from './redisBytes';
import { yieldToEventLoop } from '@shared/utils/async';
import {
  parseRedisClientList,
  parseRedisConnectionStats,
  parseRedisIndexReadRatio,
  parseRedisKeyspace,
  parseRedisLatencyLatest,
  parseRedisMemoryStats,
  parseRedisRunningQueries,
  parseRedisSlowlog,
  parseRedisThroughput
} from '@ext/dialect-redis/shared/redisTelemetry';

const REDIS_HOST = process.env.REDIS_TEST_HOST ?? '127.0.0.1';
const REDIS_PORT = process.env.REDIS_TEST_PORT ? Number(process.env.REDIS_TEST_PORT) : undefined;
const REDIS_PASSWORD = process.env.REDIS_TEST_PASSWORD ?? '';
const REDIS_RESTRICTED_USER = process.env.REDIS_TEST_RESTRICTED_USER ?? '';
const REDIS_RESTRICTED_PASSWORD = process.env.REDIS_TEST_RESTRICTED_PASSWORD ?? '';

const VALKEY_HOST = process.env.VALKEY_TEST_HOST ?? '127.0.0.1';
const VALKEY_PORT = process.env.VALKEY_TEST_PORT ? Number(process.env.VALKEY_TEST_PORT) : undefined;
const VALKEY_PASSWORD = process.env.VALKEY_TEST_PASSWORD ?? REDIS_PASSWORD;
const VALKEY_RESTRICTED_USER = process.env.VALKEY_TEST_RESTRICTED_USER ?? REDIS_RESTRICTED_USER;
const VALKEY_RESTRICTED_PASSWORD =
  process.env.VALKEY_TEST_RESTRICTED_PASSWORD ?? REDIS_RESTRICTED_PASSWORD;

function makeConfig(
  overrides: Partial<ConnectionConfig> & { host: string; port: number }
): ConnectionConfig {
  return {
    id: `redis-int-${Date.now()}`,
    name: 'Redis Integration',
    dialect: 'redis',
    user: '',
    ...overrides
  };
}

describe.skipIf(!REDIS_PORT)('RedisAdapter integration (Redis 8)', () => {
  const host = REDIS_HOST;
  const port = REDIS_PORT ?? 6379;

  it.each([
    ['no password', {}, '', 'This server needs a password.'],
    ['Cluster mode', { redisOptions: { mode: 'cluster' } }, REDIS_PASSWORD, 'Standalone mode'],
    [
      'TLS',
      { sslConfig: { mode: 'require' }, connectTimeoutSec: 1 },
      REDIS_PASSWORD,
      'turn TLS off'
    ]
  ] as const)('says what to change for %s', async (_name, options, password, words) => {
    const adapter = new RedisAdapter();
    await expect(
      adapter.connect({ ...makeConfig({ host, port }), ...options }, password)
    ).rejects.toThrow(words);
  });

  it('works on after the server dropped every client', async () => {
    const adapter = new RedisAdapter();
    const other = new RedisAdapter();
    try {
      await adapter.connect(makeConfig({ host, port }), REDIS_PASSWORD);
      await other.connect(makeConfig({ host, port }), REDIS_PASSWORD);
      const clients = [
        await adapter.getMetadataClient(0),
        await adapter.getMetadataClient(1),
        await adapter.getConsoleClient('tab-1', 1)
      ];
      const killer = await other.getMetadataClient(0);
      for (const client of clients) {
        const id = String(await client.sendCommand(['CLIENT', 'ID']));
        await killer.sendCommand(['CLIENT', 'KILL', 'ID', id]);
      }
      await expect.poll(() => clients.some(client => client.isOpen)).toBe(false);

      expect(await adapter.ping()).toBe(true);
      expect((await adapter.getDatabases()).length).toBeGreaterThan(0);
      const reply = await adapter.query(
        'CLIENT INFO',
        undefined,
        'db1',
        undefined,
        undefined,
        undefined,
        undefined,
        { sessionKey: 'tab-1' }
      );
      expect(JSON.stringify(reply.rows)).toContain(' db=1 ');
    } finally {
      await adapter.disconnect();
      await other.disconnect();
    }
  });

  it('connects, pings, formats Redis version, lists databases, and closes every D3a client', async () => {
    const adapter = new RedisAdapter();
    try {
      await adapter.connect(makeConfig({ host, port }), REDIS_PASSWORD);
      expect(adapter.getRespVersion()).toBe(3);
      expect(await adapter.ping()).toBe(true);
      expect(await adapter.getVersion()).toMatch(/^Redis \d+\./);

      const dbs = await adapter.getDatabases();
      expect(dbs.slice(0, 4)).toEqual(['db0', 'db1', 'db2', 'db3']);
      expect(dbs.length).toBeGreaterThanOrEqual(16);

      // Exercise every D3a client role and ensure disconnect closes all of them.
      const db2 = await adapter.getMetadataClient(2);
      expect(await db2.ping()).toBe('PONG');
      await db2.sendCommand(['SET', 'darang:int:db2_probe', '1', 'EX', '30']);
      await adapter.getConsoleClient('console-1', 0);
      await adapter.acquireEditClient(0);
      await adapter.openSubscriberClient('sub-1');
      expect(adapter.getTrackedClientCount()).toBe(5);
    } finally {
      await adapter.disconnect();
    }
    expect(adapter.getTrackedClientCount()).toBe(0);
  });

  it.skipIf(!REDIS_RESTRICTED_USER)(
    'falls back to INFO keyspace when a restricted ACL user cannot run CONFIG GET databases',
    async () => {
      // Seed a key in db2 as admin so INFO keyspace reports db2 as well as db0.
      const admin = new RedisAdapter();
      await admin.connect(makeConfig({ host, port, database: 'db2' }), REDIS_PASSWORD);
      try {
        const meta2 = await admin.getMetadataClient(2);
        await meta2.sendCommand(['SET', 'darang:int:ks_probe', '1', 'EX', '60']);
      } finally {
        await admin.disconnect();
      }

      const restricted = new RedisAdapter();
      try {
        await restricted.connect(
          makeConfig({ host, port, user: REDIS_RESTRICTED_USER }),
          REDIS_RESTRICTED_PASSWORD
        );
        expect(await restricted.ping()).toBe(true);
        const dbs = await restricted.getDatabases();
        expect(dbs).toContain('db0');
        expect(dbs).toContain('db2');
      } finally {
        await restricted.disconnect();
      }
    }
  );

  it('normalizes NOAUTH, WRONGPASS and out-of-range database errors with machine codes', async () => {
    const noAuth = new RedisAdapter();
    await expect(noAuth.connect(makeConfig({ host, port }), '')).rejects.toMatchObject({
      code: 'NOAUTH'
    });
    expect(noAuth.getTrackedClientCount()).toBe(0);

    const wrongPass = new RedisAdapter();
    await expect(
      wrongPass.connect(makeConfig({ host, port }), 'definitely-wrong-password')
    ).rejects.toMatchObject({
      code: 'WRONGPASS'
    });
    expect(wrongPass.getTrackedClientCount()).toBe(0);

    const badDb = new RedisAdapter();
    await expect(
      badDb.connect(makeConfig({ host, port, database: 'db999' }), REDIS_PASSWORD)
    ).rejects.toMatchObject({
      code: 'REDIS_INVALID_DB'
    });
    expect(badDb.getTrackedClientCount()).toBe(0);
  });

  describe('TLS and Unix-socket tunnel', () => {
    let tmpDir: string;
    let certPath: string;
    let tlsServer: tls.Server;
    let tlsPort: number;
    let unixTlsServer: tls.Server;
    let unixSockPath: string;
    let observedSni: string | undefined;

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'darang-redis-tls-'));
      const keyPath = path.join(tmpDir, 'server.key');
      certPath = path.join(tmpDir, 'server.crt');
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=DNS:localhost,DNS:redis.tunnel.test,IP:127.0.0.1'
        ],
        { stdio: 'ignore' }
      );
      const key = fs.readFileSync(keyPath);
      const cert = fs.readFileSync(certPath);

      const bridge = (downstream: net.Socket) => {
        const upstream = net.connect(port, host);
        downstream.pipe(upstream);
        upstream.pipe(downstream);
        downstream.on('error', () => upstream.destroy());
        upstream.on('error', () => downstream.destroy());
      };

      tlsServer = tls.createServer({ key, cert }, bridge);
      await new Promise<void>(resolve => tlsServer.listen(0, '127.0.0.1', resolve));
      const addr = tlsServer.address();
      tlsPort = typeof addr === 'object' && addr ? addr.port : 0;

      unixSockPath = path.join(tmpDir, 'tunnel.sock');
      unixTlsServer = tls.createServer(
        {
          key,
          cert,
          SNICallback(servername, cb) {
            observedSni = servername;
            cb(null, tls.createSecureContext({ key, cert }));
          }
        },
        bridge
      );
      await new Promise<void>(resolve => unixTlsServer.listen(unixSockPath, resolve));
    });

    afterAll(async () => {
      await Promise.all([
        new Promise<void>(resolve => tlsServer?.close(() => resolve())),
        new Promise<void>(resolve => unixTlsServer?.close(() => resolve()))
      ]);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('connects with TLS verify-full + CA and rejects untrusted certificates', async () => {
      const okAdapter = new RedisAdapter();
      try {
        await okAdapter.connect(
          makeConfig({
            host: 'localhost',
            port: tlsPort,
            sslConfig: { mode: 'verify-full', caCertPath: certPath }
          }),
          REDIS_PASSWORD
        );
        expect(await okAdapter.ping()).toBe(true);
      } finally {
        await okAdapter.disconnect();
      }

      const untrusted = new RedisAdapter();
      await expect(
        untrusted.connect(
          makeConfig({
            host: 'localhost',
            port: tlsPort,
            sslConfig: { mode: 'verify-full' }
          }),
          REDIS_PASSWORD
        )
      ).rejects.toMatchObject({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });

      const requireAdapter = new RedisAdapter();
      try {
        await requireAdapter.connect(
          makeConfig({
            host: '127.0.0.1',
            port: tlsPort,
            sslConfig: { mode: 'require' }
          }),
          REDIS_PASSWORD
        );
        expect(await requireAdapter.ping()).toBe(true);
      } finally {
        await requireAdapter.disconnect();
      }
    });

    it('connects over a Unix-socket tunnel with TLS verify-full and preserves SNI via tlsServername', async () => {
      observedSni = undefined;
      const adapter = new RedisAdapter();
      try {
        await adapter.connect(
          makeConfig({
            host: '127.0.0.1',
            port: 6379,
            tunnelSocketPath: unixSockPath,
            tlsServername: 'redis.tunnel.test',
            sslConfig: { mode: 'verify-full', caCertPath: certPath }
          }),
          REDIS_PASSWORD
        );
        expect(await adapter.ping()).toBe(true);
        expect(observedSni).toBe('redis.tunnel.test');
      } finally {
        await adapter.disconnect();
      }
    });
  });
});

describe.skipIf(!VALKEY_PORT)('RedisAdapter integration (Valkey 8)', () => {
  const host = VALKEY_HOST;
  const port = VALKEY_PORT ?? 6380;

  it('connects to Valkey 8, formats server_name-first version, and lists databases', async () => {
    const adapter = new RedisAdapter();
    try {
      await adapter.connect(makeConfig({ host, port }), VALKEY_PASSWORD);
      expect(await adapter.ping()).toBe(true);
      expect(await adapter.getVersion()).toMatch(/^Valkey \d+\./);
      const dbs = await adapter.getDatabases();
      expect(dbs.slice(0, 4)).toEqual(['db0', 'db1', 'db2', 'db3']);
    } finally {
      await adapter.disconnect();
    }
  });

  it.skipIf(!VALKEY_RESTRICTED_USER)(
    'falls back to INFO keyspace for a restricted ACL user on Valkey 8',
    async () => {
      const restricted = new RedisAdapter();
      try {
        await restricted.connect(
          makeConfig({ host, port, user: VALKEY_RESTRICTED_USER }),
          VALKEY_RESTRICTED_PASSWORD
        );
        expect(await restricted.ping()).toBe(true);
        const dbs = await restricted.getDatabases();
        expect(dbs).toContain('db0');
      } finally {
        await restricted.disconnect();
      }
    }
  );
});

// ── R2 (#478): keys backend — paged SCAN, key metadata and binary-safe typed reads ──

const KEYS_DB = 13;
const PREFIX = 'darang:r2:';
const BULK_KEYS = 100_000;
const SPARSE_KEYS = 5;

/** Removes every key this suite wrote, binary keys included (their bytes go back as Buffers). */
async function cleanUp(adapter: RedisAdapter): Promise<void> {
  const client = await adapter.getMetadataClient(KEYS_DB);
  let cursor = '0';
  do {
    const reply = await sendBinarySafe(client, [
      'SCAN',
      cursor,
      'MATCH',
      `${PREFIX}*`,
      'COUNT',
      '5000'
    ]);
    if (!Array.isArray(reply) || !Array.isArray(reply[1])) throw new Error('unexpected SCAN reply');
    cursor = replyText(reply[0]);
    const keys = reply[1].map(replyBytes);
    if (keys.length > 0) await sendBinarySafe(client, ['UNLINK', ...keys]);
  } while (cursor !== '0');
}

/** A signal nobody aborts. */
const live = new AbortController().signal;

/** Every key a full scan returned (SCAN may return a key more than once across pages, so this is a set). */
async function scanAll(adapter: RedisAdapter, match: string): Promise<Set<string>> {
  const seen = new Set<string>();
  let cursor: Record<string, string> | undefined;
  for (;;) {
    const page = await adapter.scanKeys(
      { database: KEYS_DB, match, cursor, pageKeys: 10_000 },
      new AbortController().signal
    );
    for (const key of page.keys) seen.add(key.bytes);
    if (page.done) return seen;
    cursor = { ...page.cursor };
  }
}

const KEY_TARGETS = [
  ['Redis 8', REDIS_HOST, REDIS_PORT, REDIS_PASSWORD],
  ['Valkey 8', VALKEY_HOST, VALKEY_PORT, VALKEY_PASSWORD]
] as const;

describe.each(KEY_TARGETS)('RedisAdapter keys backend (%s)', (_label, host, port, password) => {
  const adapter = new RedisAdapter();
  const binaryKey = Buffer.concat([Buffer.from(PREFIX), Buffer.from([0xff, 0x00, 0x80, 0x3a])]);

  beforeAll(async () => {
    if (!port) return;
    await adapter.connect(makeConfig({ host, port }), password);
    await cleanUp(adapter);
    const client = await adapter.getMetadataClient(KEYS_DB);
    const batches: Promise<unknown>[] = [];
    for (let start = 0; start < BULK_KEYS; start += 1000) {
      const args = ['MSET'];
      for (let i = start; i < start + 1000; i++) args.push(`${PREFIX}bulk:${i}`, '1');
      batches.push(client.sendCommand(args));
    }
    for (let i = 0; i < SPARSE_KEYS; i++)
      batches.push(client.sendCommand(['SET', `${PREFIX}sparse:${i}`, 'x']));
    await Promise.all(batches);
  }, 120_000);

  afterAll(async () => {
    if (!port) return;
    await cleanUp(adapter);
    await adapter.disconnect();
  }, 120_000);

  it.skipIf(!port)(
    'pages through a 100k-key keyspace and returns every key at least once, and no other',
    async () => {
      const seen = await scanAll(adapter, `${PREFIX}bulk:*`);
      expect(seen.size).toBe(BULK_KEYS);
    },
    120_000
  );

  it.skipIf(!port)(
    'a sparse MATCH neither stops early nor holds the call past its budget',
    async () => {
      const started = Date.now();
      const firstPage = await adapter.scanKeys(
        { database: KEYS_DB, match: `${PREFIX}sparse:*`, budgetMs: 50 },
        new AbortController().signal
      );
      expect(Date.now() - started).toBeLessThan(2000);
      expect(firstPage.scanCalls).toBeGreaterThan(0);

      const seen = await scanAll(adapter, `${PREFIX}sparse:*`);
      expect(seen.size).toBe(SPARSE_KEYS);
    },
    120_000
  );

  it.skipIf(!port)('an aborted signal stops a long SCAN between calls', async () => {
    const client = await adapter.getMetadataClient(KEYS_DB);
    const controller = new AbortController();
    const send = client.sendCommand;
    let scans = 0;
    // Abort from inside the third SCAN call, so the stop does not depend on timing.
    client.sendCommand = (args, options) => {
      if (String(args[0]) === 'SCAN' && ++scans === 3) controller.abort();
      return send(args, options);
    };
    try {
      const page = await adapter.scanKeys(
        { database: KEYS_DB, match: `${PREFIX}nothing:*`, budgetMs: 5000 },
        controller.signal
      );
      expect(page).toMatchObject({ done: false, scanCalls: 3 });
    } finally {
      client.sendCommand = send;
    }
  });

  it.skipIf(!port)('round-trips a binary key through SCAN, metadata and a typed read', async () => {
    const client = await adapter.getMetadataClient(KEYS_DB);
    const value = Buffer.from([0x00, 0xfe, 0x41]);
    await client.sendCommand(['SET', binaryKey, value, 'PX', '600000']);

    const all = await scanAll(adapter, `${PREFIX}*`);
    expect(all.has(binaryKey.toString('base64'))).toBe(true);

    const key = binaryKey.toString('base64');
    const info = await adapter.keyInfo({ database: KEYS_DB, key }, live);
    expect(info).toMatchObject({ type: 'string', length: '3' });
    expect(Number(info.ttlMs)).toBeGreaterThan(0);

    const read = await adapter.readValue({ database: KEYS_DB, key }, live);
    expect(read.type).toBe('string');
    if (read.type !== 'string') return;
    expect(Buffer.from(read.value.bytes, 'base64').equals(value)).toBe(true);
    expect(read.value.isUtf8).toBe(false);
    expect(read.truncated).toBe(false);
  });

  it.skipIf(!port)(
    'cuts a string at 1 MB and still shows it as text when only the cut tail is broken',
    async () => {
      const client = await adapter.getMetadataClient(KEYS_DB);
      const big = Buffer.concat([Buffer.alloc(1024 * 1024 - 1, 0x61), Buffer.from('ñ')]);
      await client.sendCommand(['SET', `${PREFIX}big`, big]);

      const read = await adapter.readValue(
        {
          database: KEYS_DB,
          key: Buffer.from(`${PREFIX}big`).toString('base64')
        },
        live
      );
      expect(read).toMatchObject({
        type: 'string',
        truncated: true,
        totalBytes: String(big.length)
      });
      if (read.type !== 'string') return;
      expect(Buffer.from(read.value.bytes, 'base64').length).toBe(1024 * 1024);
      expect(read.value.isUtf8).toBe(true);
    }
  );

  it.skipIf(!port)('reads each type binary-safe, numbers as exact text, paged', async () => {
    const client = await adapter.getMetadataClient(KEYS_DB);
    const b = (s: string) => Buffer.from(`${PREFIX}${s}`).toString('base64');
    await client.sendCommand(['SET', `${PREFIX}counter`, '0']);
    await client.sendCommand(['INCRBY', `${PREFIX}counter`, '4611686018427387904']);
    await client.sendCommand([
      'HSET',
      `${PREFIX}hash`,
      Buffer.from([0xc3, 0x28]),
      'v1',
      'f2',
      'v2'
    ]);
    await client.sendCommand(['RPUSH', `${PREFIX}list`, 'a', 'b', 'c', 'd', 'e']);
    await client.sendCommand(['SADD', `${PREFIX}set`, 'm1', 'm2']);
    await client.sendCommand(['ZADD', `${PREFIX}zset`, '1.5', 'one', '9007199254740993', 'big']);
    await client.sendCommand(['XADD', `${PREFIX}stream`, '1-1', 'f', 'a']);
    await client.sendCommand(['XADD', `${PREFIX}stream`, '2-1', 'f', 'b']);
    await client.sendCommand(['XADD', `${PREFIX}stream`, '3-1', 'f', Buffer.from([0xff])]);

    const counter = await adapter.readValue({ database: KEYS_DB, key: b('counter') }, live);
    expect(counter.type === 'string' && counter.value.display).toBe('4611686018427387904');

    const hash = await adapter.readValue({ database: KEYS_DB, key: b('hash') }, live);
    expect(hash).toMatchObject({ type: 'hash', length: '2', nextCursor: null });
    if (hash.type === 'hash') {
      const binaryField = hash.entries.find(e => !e.field.isUtf8);
      expect(binaryField && Buffer.from(binaryField.field.bytes, 'base64')).toEqual(
        Buffer.from([0xc3, 0x28])
      );
    }

    const list1 = await adapter.readValue({ database: KEYS_DB, key: b('list'), count: 2 }, live);
    expect(list1).toMatchObject({ type: 'list', length: '5', nextCursor: '2' });
    const list3 = await adapter.readValue(
      {
        database: KEYS_DB,
        key: b('list'),
        cursor: '4',
        count: 2
      },
      live
    );
    expect(list3).toMatchObject({ type: 'list', nextCursor: null });
    if (list3.type === 'list')
      expect(list3.items).toEqual([expect.objectContaining({ index: '4' })]);

    const set = await adapter.readValue({ database: KEYS_DB, key: b('set') }, live);
    expect(set).toMatchObject({ type: 'set', length: '2' });

    const zset = await adapter.readValue({ database: KEYS_DB, key: b('zset') }, live);
    expect(zset.type === 'zset' && zset.members.map(m => [m.member.display, m.score])).toEqual([
      ['one', '1.5'],
      ['big', '9007199254740992']
    ]);

    const stream1 = await adapter.readValue(
      { database: KEYS_DB, key: b('stream'), count: 2 },
      live
    );
    expect(stream1).toMatchObject({ type: 'stream', length: '3', nextCursor: '2-1' });
    const stream2 = await adapter.readValue(
      {
        database: KEYS_DB,
        key: b('stream'),
        cursor: '2-1',
        count: 2
      },
      live
    );
    expect(stream2.type === 'stream' && stream2.entries.map(e => e.id)).toEqual(['1-1']);
    if (stream1.type === 'stream') expect(stream1.entries[0].fields[0].value.isUtf8).toBe(false);

    expect(await adapter.readValue({ database: KEYS_DB, key: b('absent') }, live)).toEqual({
      type: 'missing'
    });
    const [details, absent] = await adapter.keyDetails(
      {
        database: KEYS_DB,
        keys: [b('hash'), b('absent')],
        columns: ['type', 'ttl', 'memory', 'encoding', 'length', 'idle', 'preview']
      },
      live
    );
    expect(details).toMatchObject({ type: 'hash', ttlMs: expect.stringMatching(/^-?\d+$/) });
    expect(Number(details.memoryBytes)).toBeGreaterThan(0);
    expect(details.preview).toContain(': ');
    expect(details.encoding).toBeTruthy();
    expect(absent).toEqual({
      type: 'none',
      ttlMs: '-2',
      memoryBytes: null,
      encoding: null,
      length: null,
      idleSeconds: null,
      preview: null
    });
    // Only what was asked for: a database sort reads one column of every key.
    expect(
      await adapter.keyDetails({ database: KEYS_DB, keys: [b('hash')], columns: ['length'] }, live)
    ).toEqual([{ length: details.length }]);
    expect(await adapter.keyInfo({ database: KEYS_DB, key: b('absent') }, live)).toMatchObject({
      type: 'none',
      ttlMs: '-2',
      length: null
    });
  });
});

const CONSOLE_DB = 14;
const CONSOLE_PREFIX = 'darang:r5:console:';

/** Waits until the server reports a blocked client (BLPOP, XREAD BLOCK), or a busy script (BUSY on PING). */
async function waitForServerState(
  adapter: RedisAdapter,
  state: 'blocked' | 'busy',
  timeoutMs = 5_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const probe = await adapter.getMetadataClient(0);
  while (Date.now() < deadline) {
    if (state === 'blocked') {
      const info = String(await probe.sendCommand(['INFO', 'clients']));
      if (/^blocked_clients:[1-9]/m.test(info)) return;
    } else {
      const busy = await probe.sendCommand(['PING']).then(
        () => false,
        (err: unknown) => /BUSY/.test(String(err))
      );
      if (busy) return;
    }
    await yieldToEventLoop();
  }
  throw new Error(`server never reached state ${state}`);
}
const NL = String.fromCharCode(10);

describe.each(KEY_TARGETS)('RedisAdapter command console (%s)', (_label, host, port, password) => {
  const adapter = new RedisAdapter();

  async function cleanConsoleDb(): Promise<void> {
    const client = await adapter.getMetadataClient(CONSOLE_DB);
    let cursor = '0';
    do {
      const reply = (await client.sendCommand([
        'SCAN',
        cursor,
        'MATCH',
        `${CONSOLE_PREFIX}*`,
        'COUNT',
        '500'
      ])) as [string, string[]];
      cursor = String(reply[0]);
      if (reply[1].length > 0) await client.sendCommand(['UNLINK', ...reply[1]]);
    } while (cursor !== '0');
  }

  beforeAll(async () => {
    if (!port) return;
    await adapter.connect(makeConfig({ host, port, database: `db${CONSOLE_DB}` }), password);
    await cleanConsoleDb();
  }, 30_000);

  afterAll(async () => {
    if (!port) return;
    await cleanConsoleDb();
    await adapter.disconnect();
  }, 30_000);

  it.skipIf(!port)(
    'maps replies per D4, handles SELECT, MULTI/EXEC, and read-only guard',
    async () => {
      const opts = { sessionKey: 'console-it-1' };
      const db = `db${CONSOLE_DB}`;

      // Scalar + nil
      const miss = await adapter.query(
        `GET ${CONSOLE_PREFIX}missing`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      expect(miss.rows).toEqual([{ value: '(nil)' }]);

      const setRes = await adapter.query(
        `SET ${CONSOLE_PREFIX}s "hello;world"`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      expect(setRes.rows).toEqual([{ value: 'OK' }]);

      const getRes = await adapter.query(
        `GET ${CONSOLE_PREFIX}s`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      expect(getRes.rows).toEqual([{ value: 'hello;world' }]);

      // Hash -> field, value (RESP3 map)
      await adapter.query(
        `HSET ${CONSOLE_PREFIX}h a 1 b 2`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      const hashRes = await adapter.query(
        `HGETALL ${CONSOLE_PREFIX}h`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      expect(hashRes.fields.map(f => f.name)).toEqual(['field', 'value']);
      expect(hashRes.rows).toEqual(
        expect.arrayContaining([
          { field: 'a', value: '1' },
          { field: 'b', value: '2' }
        ])
      );

      // ZRANGE ... WITHSCORES -> member, score
      await adapter.query(
        `ZADD ${CONSOLE_PREFIX}z 1.5 alice 9007199254740992 bob`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      const zRes = await adapter.query(
        `ZRANGE ${CONSOLE_PREFIX}z 0 -1 WITHSCORES`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      expect(zRes.fields.map(f => f.name)).toEqual(['member', 'score']);
      expect(zRes.rows).toEqual([
        { member: 'alice', score: '1.5' },
        { member: 'bob', score: '9007199254740992' }
      ]);

      // MULTI ... EXEC as one block
      const multiRes = await adapter.query(
        ['MULTI', `SET ${CONSOLE_PREFIX}tx 10`, `INCRBY ${CONSOLE_PREFIX}tx 5`, 'EXEC'].join(NL),
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      expect(multiRes.rows).toEqual([
        { '#': '1', value: 'OK' },
        { '#': '2', value: '15' }
      ]);

      // SELECT changes sessionDatabase and switches the tab's database
      const selRes = await adapter.query(
        `SELECT ${CONSOLE_DB}`,
        undefined,
        'db0',
        undefined,
        undefined,
        'redis',
        undefined,
        opts
      );
      expect(selRes.sessionDatabase).toBe(`db${CONSOLE_DB}`);

      // Read-only guard allows GET/CONFIG GET/EVAL_RO and refuses SET/EVAL
      const roGet = await adapter.query(
        `GET ${CONSOLE_PREFIX}s`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        {
          ...opts,
          readOnly: true
        }
      );
      expect(roGet.rows).toEqual([{ value: 'hello;world' }]);

      await expect(
        adapter.query(
          `SET ${CONSOLE_PREFIX}ro nope`,
          undefined,
          db,
          undefined,
          undefined,
          'redis',
          undefined,
          {
            ...opts,
            readOnly: true
          }
        )
      ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });

      await expect(
        adapter.query(
          'EVAL "return 1" 0',
          undefined,
          db,
          undefined,
          undefined,
          'redis',
          undefined,
          {
            ...opts,
            readOnly: true
          }
        )
      ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });

      // COMMAND DOCS succeeds and caches
      const docs = await adapter.commandDocs(new AbortController().signal);
      expect(docs.some(d => d.name === 'GET')).toBe(true);
      expect(docs.some(d => d.name === 'CONFIG GET')).toBe(true);
    }
  );

  it.skipIf(!port)(
    'cancels a blocked BLPOP via CLIENT UNBLOCK and a busy Lua script via SCRIPT KILL',
    async () => {
      const db = `db${CONSOLE_DB}`;
      const sessionKey = 'console-cancel-it';

      // 1. Blocked BLPOP
      const blockedErr = adapter
        .query(
          `BLPOP ${CONSOLE_PREFIX}never_pushed 0`,
          undefined,
          db,
          undefined,
          undefined,
          'redis',
          undefined,
          { sessionKey, queryId: 'it-blpop' }
        )
        .then(
          () => null,
          err => err
        );
      await waitForServerState(adapter, 'blocked');
      expect(await adapter.cancelQuery('it-blpop')).toBe(true);
      expect(await blockedErr).toMatchObject({ code: 'ECANCEL' });

      // Console client and metadata client remain usable immediately after unblock.
      const pingAfter = await adapter.query(
        'PING',
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        {
          sessionKey
        }
      );
      expect(pingAfter.rows).toEqual([{ value: 'PONG' }]);
      expect(await adapter.ping()).toBe(true);

      // 2. Busy read-only Lua script -> SCRIPT KILL
      const busyErr = adapter
        .query(
          'EVAL "while true do end" 0',
          undefined,
          db,
          undefined,
          undefined,
          'redis',
          undefined,
          { sessionKey, queryId: 'it-lua', confirmed: true }
        )
        .then(
          () => null,
          err => err
        );
      // Other clients get BUSY only after busy-reply-threshold (5 s by default).
      await waitForServerState(adapter, 'busy', 15_000);
      expect(await adapter.cancelQuery('it-lua')).toBe(true);
      expect(await busyErr).toMatchObject({ code: 'ECANCEL' });

      const pingAfterScript = await adapter.query(
        'PING',
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        {
          sessionKey
        }
      );
      expect(pingAfterScript.rows).toEqual([{ value: 'PONG' }]);
    },
    30_000
  );

  it.skipIf(!port)(
    'refuses FLUSHDB on CONSOLE_DB with ECONFIRM unless confirmed: true',
    async () => {
      const db = `db${CONSOLE_DB}`;
      const sessionKey = 'console-confirm-it';
      const sentinelKey = `${CONSOLE_PREFIX}flush_guard`;

      await adapter.query(
        `SET ${sentinelKey} alive`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        { sessionKey }
      );

      await expect(
        adapter.query('FLUSHDB', undefined, db, undefined, undefined, 'redis', undefined, {
          sessionKey
        })
      ).rejects.toMatchObject({ code: 'ECONFIRM' });

      // Key must still exist after the refused FLUSHDB.
      const stillThere = await adapter.query(
        `GET ${sentinelKey}`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        { sessionKey }
      );
      expect(stillThere.rows).toEqual([{ value: 'alive' }]);

      // With confirmed: true, FLUSHDB succeeds on CONSOLE_DB.
      const flushed = await adapter.query(
        'FLUSHDB',
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        { sessionKey, confirmed: true }
      );
      expect(flushed.rows).toEqual([{ value: 'OK' }]);

      const afterFlush = await adapter.query(
        `GET ${sentinelKey}`,
        undefined,
        db,
        undefined,
        undefined,
        'redis',
        undefined,
        { sessionKey }
      );
      expect(afterFlush.rows).toEqual([{ value: '(nil)' }]);
    },
    15_000
  );
});

const RESTRICTED_TARGETS = [
  ['Redis 8', REDIS_HOST, REDIS_PORT, REDIS_RESTRICTED_USER, REDIS_RESTRICTED_PASSWORD],
  ['Valkey 8', VALKEY_HOST, VALKEY_PORT, VALKEY_RESTRICTED_USER, VALKEY_RESTRICTED_PASSWORD]
] as const;

describe.each(RESTRICTED_TARGETS)(
  'RedisAdapter console cancel without CLIENT permission (%s)',
  (_label, host, port, user, password) => {
    const adapter = new RedisAdapter();

    beforeAll(async () => {
      if (!port || !user) return;
      await adapter.connect(makeConfig({ host, port, user }), password);
    });

    afterAll(async () => {
      if (port && user) await adapter.disconnect();
    });

    it.skipIf(!port || !user)(
      'reopens only the console client when CLIENT UNBLOCK is refused',
      async () => {
        // The lab's restricted user has +@read but no CLIENT: XREAD BLOCK 0 blocks, CLIENT ID/UNBLOCK are refused.
        const opts = { sessionKey: 'console-noperm-it', queryId: 'it-xread' };
        const blocked = adapter
          .query(
            `XREAD BLOCK 0 STREAMS ${CONSOLE_PREFIX}never_written $`,
            undefined,
            `db${CONSOLE_DB}`,
            undefined,
            undefined,
            'redis',
            undefined,
            opts
          )
          .then(
            () => null,
            err => err
          );
        await waitForServerState(adapter, 'blocked');
        expect(await adapter.cancelQuery('it-xread')).toBe(true);
        expect(await blocked).toMatchObject({ code: 'ECANCEL' });

        const pingAfter = await adapter.query(
          'PING',
          undefined,
          `db${CONSOLE_DB}`,
          undefined,
          undefined,
          'redis',
          undefined,
          { sessionKey: opts.sessionKey }
        );
        expect(pingAfter.rows).toEqual([{ value: 'PONG' }]);
      },
      30_000
    );
  }
);

// ── R6 (#482): server info telemetry through adapter.query internal path ──

describe.each(KEY_TARGETS)('RedisAdapter server info (%s)', (_label, host, port, password) => {
  const adapter = new RedisAdapter();

  beforeAll(async () => {
    if (!port) return;
    await adapter.connect(makeConfig({ host, port }), password);
  });

  afterAll(async () => {
    if (port) await adapter.disconnect();
  });

  it.skipIf(!port)(
    'returns parseable INFO, CLIENT LIST, SLOWLOG and LATENCY replies through internal query()',
    async () => {
      const connRes = await adapter.query(
        'INFO clients',
        [],
        '0',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      const connStats = parseRedisConnectionStats(connRes.rows);
      expect(connStats.connected).toBeGreaterThanOrEqual(1);
      expect(connStats.active).toBeGreaterThanOrEqual(0);

      const statsRes = await adapter.query(
        'INFO stats',
        [],
        '0',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      const hitRatio = parseRedisIndexReadRatio(statsRes.rows);
      expect(hitRatio).toBeGreaterThanOrEqual(0);
      expect(hitRatio).toBeLessThanOrEqual(100);

      const tpRes = await adapter.query(
        'INFO commandstats',
        [],
        '0',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      const tp = parseRedisThroughput(tpRes.rows);
      expect(tp.fetched + tp.inserted + tp.updated + tp.deleted).toBeGreaterThan(0);

      const listRes = await adapter.query(
        'CLIENT LIST',
        [],
        '0',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      expect(parseRedisClientList(String(listRes.rows[0]?.value)).length).toBeGreaterThanOrEqual(1);
      const running = parseRedisRunningQueries(listRes.rows, false);
      expect(running.map(query => query.query)).not.toContain('client|list');

      const meta = await adapter.getMetadataClient(0);
      const original = await meta.sendCommand(['CONFIG', 'GET', 'slowlog-log-slower-than']);
      const originalValue = Array.isArray(original) ? String(original[1] ?? '10000') : '10000';
      try {
        await meta.sendCommand(['CONFIG', 'SET', 'slowlog-log-slower-than', '0']);
        await meta.ping();
        const slowRes = await adapter.query(
          'SLOWLOG GET 128',
          [],
          '0',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined
        );
        const slowEntries = parseRedisSlowlog(slowRes.rows);
        expect(slowEntries.length).toBeGreaterThan(0);
      } finally {
        await meta.sendCommand(['CONFIG', 'SET', 'slowlog-log-slower-than', originalValue]);
      }

      const latencyRes = await adapter.query(
        'LATENCY LATEST',
        [],
        '0',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      expect(Array.isArray(parseRedisLatencyLatest(latencyRes.rows))).toBe(true);

      const memRes = await adapter.query(
        'MEMORY STATS',
        [],
        '0',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      const memCard = parseRedisMemoryStats(memRes.rows);
      expect(memCard.kind).toBe('stats');
      if (memCard.kind === 'stats') {
        expect(memCard.items.some(item => item.label === 'Used')).toBe(true);
      }

      const keyspaceRes = await adapter.query(
        'INFO keyspace',
        [],
        '0',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      const ksCard = parseRedisKeyspace(keyspaceRes.rows);
      expect(ksCard.kind).toBe('table');
      if (ksCard.kind === 'table') {
        expect(ksCard.columns).toEqual(['Database', 'Keys', 'Expires', 'Avg TTL']);
      }
    }
  );
});

describe.each(RESTRICTED_TARGETS)(
  'RedisAdapter server info ACL refusal (%s)',
  (_label, host, port, user, password) => {
    const adapter = new RedisAdapter();

    beforeAll(async () => {
      if (!port || !user) return;
      await adapter.connect(makeConfig({ host, port, user }), password);
    });

    afterAll(async () => {
      if (port && user) await adapter.disconnect();
    });

    it.skipIf(!port || !user)(
      'reports a clear ACL message when a restricted user is denied CLIENT LIST',
      async () => {
        await expect(
          adapter.query(
            'CLIENT LIST',
            [],
            '0',
            undefined,
            undefined,
            undefined,
            undefined,
            undefined
          )
        ).rejects.toThrow(/not allowed/i);
      }
    );
  }
);
