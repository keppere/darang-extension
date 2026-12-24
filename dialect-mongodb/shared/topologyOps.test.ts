import { describe, expect, it } from 'vitest';
import {
  durationText,
  partProblem,
  readBalancer,
  readOplogWindow,
  readReplicaSet,
  readRouter,
  readShard,
  readShardData,
  readShardedCollection,
  readZones,
  shardShares,
  withChunks,
  withoutHosts,
  type TopologyPart
} from './topologyOps';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000);
const NEVER = new Date(0);
const read = <T>(value: T): TopologyPart<T> => ({ kind: 'read', value });
const refused = { kind: 'refused', problem: 'No.' } as const;

/** Answers of a five-member set: a primary, two secondaries (one of them down), a delayed hidden member and an arbiter. */
const HELLO = {
  setName: 'rs0',
  hosts: ['a:1', 'b:1', 'c:1'],
  arbiters: ['e:1'],
  me: 'a:1',
  primary: 'a:1',
  isWritablePrimary: true,
  secondary: false
};
const STATUS = {
  set: 'rs0',
  members: [
    {
      ...{ name: 'a:1', health: 1, state: 1, stateStr: 'PRIMARY', uptime: 90_000 },
      ...{ optimeDate: at(5_000), syncSourceHost: '', electionDate: at(10), self: true },
      lastHeartbeatMessage: ''
    },
    {
      ...{ name: 'b:1', health: 1, state: 2, stateStr: 'SECONDARY', uptime: 80_000 },
      ...{ optimeDate: at(4_988), syncSourceHost: 'a:1', lastHeartbeatMessage: '' }
    },
    {
      ...{ name: 'c:1', health: 0, state: 8, stateStr: '(not reachable/healthy)', uptime: 0 },
      ...{ optimeDate: NEVER, syncSourceHost: '', lastHeartbeatMessage: 'Connection refused' }
    },
    {
      ...{ name: 'd:1', health: 1, state: 2, stateStr: 'SECONDARY', uptime: 70_000 },
      ...{ optimeDate: at(1_400), syncSourceHost: 'b:1', lastHeartbeatMessage: '' }
    },
    { name: 'e:1', health: 1, state: 7, stateStr: 'ARBITER', uptime: 60_000 }
  ],
  electionCandidateMetrics: { lastElectionReason: 'priorityTakeover' }
};
const member = (host: string, more: object = {}) => ({ host, priority: 1, votes: 1, ...more });
const CONFIG = {
  config: {
    members: [
      member('a:1', { priority: 2 }),
      member('b:1'),
      member('c:1'),
      member('d:1', { priority: 0, votes: 0, hidden: true, secondaryDelaySecs: 3_600 }),
      member('e:1', { priority: 0, arbiterOnly: true })
    ]
  }
};
const ANSWERS = {
  version: '8.0.4',
  hello: HELLO,
  status: read<unknown>(STATUS),
  config: read<unknown>(CONFIG),
  oplog: refused
};

describe('a replica set', () => {
  const { members, ...set } = readReplicaSet(ANSWERS);
  const byHost = new Map(members.map(entry => [entry.host, entry]));

  it('has a name, a primary and its last election', () => {
    expect(set).toEqual({
      kind: 'replicaSet',
      version: '8.0.4',
      name: 'rs0',
      hasPrimary: true,
      election: { atMs: at(10).getTime(), reason: 'priorityTakeover' },
      oplog: refused
    });
  });

  it('measures the lag from the primary, which has none itself', () => {
    expect(byHost.get('a:1')).not.toHaveProperty('lagSecs');
    expect(byHost.get('b:1')).toMatchObject({ lagSecs: 12, syncSource: 'a:1' });
    expect(byHost.get('d:1')).toMatchObject({ lagSecs: 3_600, delaySecs: 3_600, isHidden: true });
    expect(byHost.get('e:1')).toMatchObject({ state: 'ARBITER', priority: 0 });
    expect(byHost.get('e:1')).not.toHaveProperty('lagSecs');
  });

  it('shows a member that cannot be reached as that, without the zeros it is reported with', () => {
    expect(byHost.get('c:1')).toEqual({
      host: 'c:1',
      state: 'DOWN',
      isReachable: false,
      isSelf: false,
      isHidden: false,
      priority: 1,
      votes: 1,
      problem: 'Connection refused'
    });
  });

  it('reads the delay of a server before 5.0', () => {
    const config = { config: { members: [{ host: 'd:1', slaveDelay: 60 }] } };
    const [first] = readReplicaSet({ ...ANSWERS, config: read<unknown>(config) }).members;
    expect(first.delaySecs).toBe(60);
  });

  it('has no lag and no election without a primary', () => {
    const [, ...others] = STATUS.members;
    const status = read<unknown>({ ...STATUS, members: others });
    const headless = readReplicaSet({
      ...ANSWERS,
      hello: { ...HELLO, primary: undefined },
      status
    });
    expect(headless.hasPrimary).toBe(false);
    expect(headless.election).toBeUndefined();
    expect(headless.members.some(({ lagSecs }) => lagSecs !== undefined)).toBe(false);
  });

  it('never shows a member ahead of its primary', () => {
    const [primary, secondary] = STATUS.members;
    const members = [primary, { ...secondary, optimeDate: at(5_001) }];
    const status = read<unknown>({ ...STATUS, members });
    expect(readReplicaSet({ ...ANSWERS, status }).members[1].lagSecs).toBe(0);
  });

  it('knows from its settings who is hidden when it may not ask how they are', () => {
    const partial = readReplicaSet({ ...ANSWERS, status: refused });
    expect(partial.statusProblem).toBe('No.');
    expect(partial.members).toHaveLength(5);
    expect(partial.members[3]).toMatchObject({ isHidden: true, delaySecs: 3_600 });
    expect(partial.members[3].state).toBeUndefined();
    expect(partial.members.map(({ state }) => state).filter(Boolean)).toEqual([
      'PRIMARY',
      'ARBITER'
    ]);
  });

  it('falls back on what any user may know', () => {
    const { members: known, hasPrimary } = readReplicaSet({
      ...ANSWERS,
      status: refused,
      config: refused
    });
    expect(hasPrimary).toBe(true);
    expect(known.map(({ host, state }) => [host, state])).toEqual([
      ['a:1', 'PRIMARY'],
      ['b:1', undefined],
      ['c:1', undefined],
      ['e:1', 'ARBITER']
    ]);
  });

  it('has the window of its oplog, with sizes where they are known', () => {
    const [first, last] = [{ wall: at(0) }, { wall: at(60) }];
    const stats = { storageStats: { size: 10, maxSize: 100 } };
    const window = { firstMs: at(0).getTime(), lastMs: at(60).getTime() };
    expect(readOplogWindow(first, last, stats)).toEqual({
      ...window,
      usedBytes: 10,
      maxBytes: 100
    });
    expect(readOplogWindow(first, last, undefined)).toEqual(window);
    expect(readOplogWindow(null, null, stats)).toBeUndefined();
  });
});

describe('a sharded cluster', () => {
  it('tells a router that reports from one that is gone', () => {
    const now = at(100).getTime();
    const router = { _id: 'r:1', mongoVersion: '7.0.1', up: 500 };
    expect(readRouter({ ...router, ping: at(95) }, now)).toEqual({
      host: 'r:1',
      version: '7.0.1',
      isAlive: true,
      lastSeenMs: at(95).getTime(),
      uptimeSecs: 500
    });
    const gone = readRouter({ ...router, ping: at(0) }, now);
    expect(gone.isAlive).toBe(false);
    expect(gone.uptimeSecs).toBeUndefined();
  });

  it('reads the members, zones and removal of a shard', () => {
    const shard = { _id: 's1', host: 'rs1/a:1,b:1', state: 1, tags: ['EU'], draining: true };
    expect(readShard(shard)).toEqual({
      name: 's1',
      replicaSet: 'rs1',
      hosts: ['a:1', 'b:1'],
      zones: ['EU'],
      isDraining: true
    });
    expect(readShard({ _id: 's2', host: 'a:1' })).toMatchObject({ hosts: ['a:1'], zones: [] });
  });

  it.each([
    [
      'on and running',
      { mode: 'full', inBalancerRound: true },
      null,
      { isOn: true, isRunning: true }
    ],
    ['off', { mode: 'off', inBalancerRound: false }, null, { isOn: false, isRunning: false }],
    ['only splitting', { mode: 'autoSplitOnly' }, null, { isOn: false }],
    [
      'off, from its settings alone',
      undefined,
      { _id: 'balancer', stopped: true },
      { isOn: false }
    ],
    ['on, as it is without any settings', undefined, null, { isOn: true }],
    [
      'on within its hours',
      { mode: 'full' },
      { activeWindow: { start: '23:00', stop: '6:00' } },
      { isOn: true, window: { start: '23:00', stop: '6:00' } }
    ]
  ])('has a balancer that is %s', (_what, status, settings, expected) => {
    expect(readBalancer(status, settings)).toEqual(expected);
  });

  it('reads a sharded collection and its key in order', () => {
    const key = [
      { k: 'region', v: 1 },
      { k: '0', v: 'hashed' }
    ];
    expect(readShardedCollection({ _id: 'shop.a.b', key, unique: true, noBalance: true })).toEqual({
      database: 'shop',
      collection: 'a.b',
      key: [
        { field: 'region', direction: '1' },
        { field: '0', direction: 'hashed' }
      ],
      isUnique: true,
      isTimeSeries: false,
      isBalancingOff: true
    });
  });

  it('calls a time series by its own name', () => {
    const series = readShardedCollection({ _id: 'shop.system.buckets.heat', key: null });
    expect(series).toMatchObject({ collection: 'heat', isTimeSeries: true, key: [] });
  });

  it('gives every collection its chunks, and one without any an empty list', () => {
    const collections = ['shop.a', 'shop.b'].map(_id => readShardedCollection({ _id }));
    const counts = [
      { index: 0, shard: 's1', count: 3 },
      { index: 0, shard: 's2', count: 1 }
    ];
    expect(withChunks(collections, counts).map(({ chunks }) => chunks)).toEqual([
      [
        { shard: 's1', count: 3 },
        { shard: 's2', count: 1 }
      ],
      []
    ]);
  });

  it('joins zones from the ranges and from the shards', () => {
    const shard = (_id: string, ...tags: string[]) => readShard({ _id, host: '', tags });
    const range = (ns: string, tag: string, count: number) => ({ _id: { ns, tag }, count });
    const groups = [range('shop.a', 'EU', 2), range('shop.b', 'LOST', 1)];
    const shards = [shard('s1', 'EU'), shard('s2', 'EU', 'US')];
    expect(readZones(groups, shards)).toEqual({
      zones: [
        { name: 'EU', shards: ['s1', 's2'], ranges: [{ namespace: 'shop.a', count: 2 }] },
        { name: 'LOST', shards: [], ranges: [{ namespace: 'shop.b', count: 1 }] },
        { name: 'US', shards: ['s2'], ranges: [] }
      ],
      isCut: false
    });
    expect(readZones(groups, [], 1)).toMatchObject({ zones: [{ name: 'EU' }], isCut: true });
  });
});

describe('how a collection is spread', () => {
  it('has a share for every shard of the cluster', () => {
    const chunks = [
      { shard: 's1', count: 3 },
      { shard: 's2', count: 1 }
    ];
    const data = readShardData([{ shard: 's1', storageStats: { size: 50 } }, {}]);
    expect(shardShares(['s1', 's2', 's3'], chunks, data)).toEqual([
      { shard: 's1', chunks: 3, dataBytes: 50, chunkShare: 0.75, dataShare: 1 },
      { shard: 's2', chunks: 1, dataBytes: 0, chunkShare: 0.25, dataShare: 0 },
      { shard: 's3', chunks: 0, dataBytes: 0, chunkShare: 0, dataShare: 0 }
    ]);
  });

  it('leaves out what was not read', () => {
    const [share] = shardShares([], [{ shard: 's1', count: 1 }], undefined);
    expect(share).toEqual({ shard: 's1', chunks: 1, chunkShare: 1, dataShare: 0 });
  });
});

describe('problems', () => {
  it.each([
    ['Unauthorized', 'Your user has no access to X. It needs Y.'],
    ['MaxTimeMSExpired', 'Reading X took too long and was ended.'],
    ['AtlasError', "This server does not offer X. Atlas's shared tiers refuse it, for example."],
    ['Other', 'The server did not give X (Other).'],
    [undefined, 'The server did not give X.']
  ])('explains %s', (code, text) => {
    expect(partProblem(code, 'X', 'Y')).toBe(text);
  });

  it('keeps host names out of an error', () => {
    const refusedByHost = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:27017'), {
      code: 'ECONNREFUSED'
    });
    expect(withoutHosts(refusedByHost)).toMatchObject({
      message: 'The server did not answer (ECONNREFUSED).',
      code: 'ECONNREFUSED'
    });
    const closed = Object.assign(new Error('connection to db.example.test closed'), {
      name: 'MongoNetworkError'
    });
    expect(withoutHosts(closed).message).toBe('The server did not answer.');
  });

  it('keeps what the pack itself says, and a bug', () => {
    const stopped = Object.assign(new Error('Stopped.'), { code: 'MONGO_STOPPED' });
    const bug = new TypeError('x is not a function');
    expect(withoutHosts(stopped)).toBe(stopped);
    expect(withoutHosts(bug)).toBe(bug);
  });
});

it.each([
  [0, '0 s'],
  [59.6, '1 min'],
  [125, '2 min 5 s'],
  [3_600, '1 h'],
  [100_000, '1 d 3 h']
])('writes %s seconds as %s', (seconds, text) => {
  expect(durationText(seconds)).toBe(text);
});
