import { describe, expect, it } from 'vitest';
import {
  addSample,
  HISTORY_MAX,
  isUnusedIndex,
  listOperations,
  LOG_DETAILS_MAX,
  LOG_LINES_MAX,
  OPERATIONS_MAX,
  ratesBetween,
  readCollectionSize,
  readIndexUses,
  readLogLine,
  readProfilerStatus,
  readServerLog,
  readServerSample,
  type ServerHistory,
  type ServerSample
} from './insightsOps';
import type { ServerOperation } from './serverOperations';

const STATUS = {
  host: 'db:27017',
  pid: 7,
  process: 'mongod',
  uptimeMillis: 10_000,
  localTime: new Date(1_000),
  connections: { current: 5, available: 95, active: 2 },
  opcounters: { insert: 10, query: 20, update: 0, delete: 0, getmore: 0, command: 100 },
  network: { bytesIn: 1_000, bytesOut: 2_000, numRequests: 50 },
  mem: { resident: 100 },
  wiredTiger: {
    cache: {
      'maximum bytes configured': 1_000,
      'bytes currently in the cache': 400,
      'tracked dirty bytes in the cache': 10,
      'pages read into cache': 10,
      'pages requested from the cache': 100
    }
  },
  globalLock: { currentQueue: { readers: 1, writers: 2 } },
  queues: {
    execution: { read: { out: 1, totalTickets: 128 }, write: { out: 0, totalTickets: 128 } }
  },
  asserts: { regular: 1, warning: 2, msg: 0, user: 30, tripwire: 0 }
};
const sample = (fields: object = {}) => readServerSample({ ...STATUS, ...fields });

describe('the state of a server', () => {
  it('reads connections, memory, cache, queues and assertions', () => {
    expect(sample()).toMatchObject({
      isRouter: false,
      connections: { current: 5, available: 95, active: 2 },
      residentBytes: 100 * 1024 * 1024,
      cache: { maxBytes: 1_000, usedBytes: 400 },
      queues: { readers: 1, writers: 2, readTickets: { used: 1, total: 128 } },
      asserts: { user: 30, warning: 2, server: 1 }
    });
  });

  it('finds the tickets where servers before 8.0 have them', () => {
    const { queues } = sample({
      queues: undefined,
      wiredTiger: { concurrentTransactions: { write: { out: 3, totalTickets: 64 } } }
    });
    expect(queues?.writeTickets).toEqual({ used: 3, total: 64 });
  });

  it('has no cache and no queues for a router', () => {
    const router = sample({ process: 'mongos', wiredTiger: undefined });
    expect(router.isRouter).toBe(true);
    expect(router).not.toHaveProperty('cache');
    expect(router).not.toHaveProperty('queues');
  });
});

describe('rates', () => {
  const later = {
    uptimeMillis: 12_000,
    opcounters: { ...STATUS.opcounters, insert: 30, query: 21 },
    network: { bytesIn: 3_000, bytesOut: 2_000, numRequests: 60 }
  };

  it('are the differences between two samples, for each second', () => {
    const rates = ratesBetween(sample(), sample(later));
    expect(rates).toMatchObject({
      operations: { insert: 10, query: 0.5, command: 0 },
      bytesIn: 1_000,
      bytesOut: 0,
      requests: 5
    });
    expect(rates).not.toHaveProperty('cacheMissShare');
  });

  it.each([
    ['another router', { ...later, host: 'other:27017' }],
    ['a restarted server', { ...later, pid: 8, uptimeMillis: 500 }],
    ['the same moment', {}]
  ])('do not exist for %s', (_what, fields) => {
    expect(ratesBetween(sample(), sample(fields))).toBeUndefined();
  });

  it('keep each router apart, and only the last ones', () => {
    const read = (value: ServerSample) => ({ kind: 'read', value }) as const;
    let history: ServerHistory | undefined;
    for (let n = 0; n < 2 * HISTORY_MAX + 10; n++) {
      const host = n % 2 === 0 ? 'r1:1' : 'r2:1';
      history = addSample(history, read(sample({ host, uptimeMillis: 1_000 * (n + 1) })));
    }
    expect(history?.latest.map(({ host }) => host)).toEqual(['r2:1', 'r1:1']);
    expect(history?.points).toHaveLength(HISTORY_MAX);
  });

  it('stay when a sample is refused, with the reason until the next one', () => {
    const before = addSample(undefined, { kind: 'read', value: sample() });
    const refused = addSample(before, { kind: 'refused', problem: 'No.' });
    expect(refused).toEqual({ ...before, problem: 'No.' });
    expect(addSample(refused, { kind: 'read', value: sample(later) }).problem).toBeUndefined();
  });
});

describe('sizes and index use', () => {
  it('adds up what the shards store', () => {
    const shard = (count: number) => ({
      storageStats: { count, size: 10, storageSize: 5, totalIndexSize: 4, indexSizes: { _id_: 4 } }
    });
    expect(readCollectionSize('orders', [shard(1), shard(2)])).toEqual({
      collection: 'orders',
      documents: 3,
      dataBytes: 20,
      storageBytes: 10,
      indexBytes: 8,
      indexSizes: { _id_: 8 }
    });
  });

  it('has no count for a time series, for which the server gives none', () => {
    const stats = { storageStats: { size: 10, storageSize: 5, totalIndexSize: 4 } };
    expect(readCollectionSize('readings', [stats])).not.toHaveProperty('documents');
    // An empty collection does have a count.
    expect(readCollectionSize('empty', [{ storageStats: { count: 0 } }]).documents).toBe(0);
  });

  const indexOn = (host: string, ops: number, since: number, more: object = {}) => ({
    name: 'city_1',
    key: [{ k: 'city', v: 1 }],
    host,
    accesses: { ops, since: new Date(since) },
    spec: {},
    ...more
  });

  it('counts an index over the shards, from when all of them count', () => {
    const [index] = readIndexUses('orders', [indexOn('a:1', 2, 100), indexOn('b:1', 3, 200)]);
    expect(index).toMatchObject({
      key: '{ city: 1 }',
      operations: 5,
      sinceMs: 200,
      hosts: ['a:1', 'b:1']
    });
    expect(isUnusedIndex(index)).toBe(false);
  });

  it('calls an index unused, but not the one on _id or one that is being built', () => {
    const unused = (more: object = {}) =>
      readIndexUses('orders', [indexOn('a:1', 0, 100, more)]).map(isUnusedIndex)[0];
    expect(unused()).toBe(true);
    expect(unused({ name: '_id_' })).toBe(false);
    expect(unused({ building: true })).toBe(false);
  });

  it('knows a unique and a TTL index, which work without being counted', () => {
    const spec = { unique: true, expireAfterSeconds: 0 };
    expect(readIndexUses('orders', [indexOn('a:1', 0, 1, { spec })])[0]).toMatchObject({
      isUnique: true,
      isTtl: true
    });
  });
});

describe('running operations', () => {
  const operation = (fields: Partial<ServerOperation>) =>
    ({ owner: 'user', ...fields }) as ServerOperation;

  it('come with the longest first, and the work of the server last', () => {
    const { items } = listOperations([
      operation({ opId: 'server', owner: 'server', durationMs: 9_999 }),
      operation({ opId: 'short', durationMs: 1 }),
      operation({ opId: 'long', durationMs: 50 })
    ]);
    expect(items.map(({ opId }) => opId)).toEqual(['long', 'short', 'server']);
  });

  it('are cut, with the number of all', () => {
    const many = Array.from({ length: OPERATIONS_MAX + 5 }, () => operation({}));
    const { items, total } = listOperations(many);
    expect([items.length, total]).toEqual([OPERATIONS_MAX, OPERATIONS_MAX + 5]);
  });
});

describe('the profiler', () => {
  it('reads its level, threshold, share and filter', () => {
    expect(readProfilerStatus({ was: 1, slowms: 50, sampleRate: 0.5, filter: {} })).toEqual({
      level: 1,
      slowMs: 50,
      sampleRate: 0.5,
      hasFilter: true
    });
  });
});

describe('the log', () => {
  const line = (fields: object = {}) =>
    JSON.stringify({
      t: { $date: '2026-01-02T03:04:05.000+00:00' },
      s: 'I',
      c: 'COMMAND',
      ctx: 'conn1',
      msg: 'Slow query',
      ...fields
    });

  it('reads a line with its time, level and part', () => {
    expect(readLogLine(line({ s: 'W', attr: { ns: 'shop.orders' } }))).toEqual({
      atMs: Date.UTC(2026, 0, 2, 3, 4, 5),
      severity: 'warning',
      component: 'COMMAND',
      message: 'Slow query',
      details: '{"ns":"shop.orders"}'
    });
  });

  it('reads the lines of servers before 4.4', () => {
    const old = '2020-05-20T19:17:06.188+0000 E  ACCESS   [conn1] Not authorized';
    expect(readLogLine(old)).toMatchObject({
      severity: 'error',
      component: 'ACCESS',
      message: 'Not authorized'
    });
  });

  it.each([
    'Auth metrics report',
    'Received first command on ingress connection since session start or auth handshake'
  ])('leaves prose with the name of a call alone: %s', msg => {
    expect(readLogLine(line({ msg })).message).toBe(msg);
    expect(readLogLine(line({ msg: `${msg}: db.auth("bob", "hunter2")` })).message).not.toContain(
      'hunter2'
    );
  });

  const user = { createUser: 'bob', pwd: 'hunter2' };
  it.each([
    ['in a command', line({ attr: { command: user } })],
    ['in a command as text', line({ attr: { command: JSON.stringify(user) } })],
    ['in an address', line({ attr: { uri: 'mongodb://bob:hunter2@db:1' } })],
    ['in the message', line({ msg: 'connecting to mongodb://bob:hunter2@db:1' })],
    [
      'in a line of an older server',
      `2020-05-20T19:17:06.188+0000 I  COMMAND  [conn1] command admin.$cmd ${JSON.stringify(user)}`
    ],
    ['in a line that is cut off', line({ attr: { command: user, z: 1 } }).slice(0, -8)],
    [
      'before the cut of a long line',
      line({ attr: { command: user, z: 'x'.repeat(2 * LOG_DETAILS_MAX) } })
    ]
  ])('shows no credential %s', (_what, text) => {
    const { message, details = '' } = readLogLine(text);
    expect(message + details).toContain('[REDACTED]');
    expect(message + details).not.toContain('hunter2');
    expect(details.length).toBeLessThanOrEqual(LOG_DETAILS_MAX + 1);
  });

  it('gives the newest first, cut, or problems only', () => {
    const lines = Array.from({ length: LOG_LINES_MAX + 1 }, (_, n) =>
      line({ msg: `line ${n}`, s: n === 3 ? 'E' : 'I' })
    );
    const all = readServerLog(lines, { onlyProblems: false });
    expect(all.items[0].message).toBe(`line ${LOG_LINES_MAX}`);
    expect([all.items.length, all.total]).toEqual([LOG_LINES_MAX, LOG_LINES_MAX + 1]);
    const problems = readServerLog(lines, { onlyProblems: true });
    expect(problems.items.map(({ message }) => message)).toEqual(['line 3']);
  });
});
