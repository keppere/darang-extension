// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';

vi.hoisted(() => {
  // The grid's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const connection = vi.hoisted(() => ({ status: 'connected' }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(() => Promise.resolve({ status: 'connected' }))
}));
vi.mock('@host/renderer/tabs', () => ({
  focusTab: vi.fn(),
  listTabs: vi.fn(() => []),
  openTab: vi.fn(() => 'new-tab'),
  updateTabPayload: vi.fn()
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { focusTab, listTabs, openTab } from '@host/renderer/tabs';
import type {
  MongoTopology,
  ReplicaMember,
  ReplicaSetTopology,
  ShardedCollection,
  ShardedTopology
} from '@ext/dialect-mongodb/shared/topologyOps';
import { callMongo } from '../mongo.api';
import { MongoTopologyTab } from './MongoTopologyTab';
import { openTopologyTab } from './topologyTabKind';

const refused = { kind: 'refused', problem: 'Needs clusterMonitor.' } as const;
const read = <T,>(value: T) => ({ kind: 'read', value }) as const;

const STANDALONE: MongoTopology = { kind: 'standalone', version: '8.0.4', host: 'db:27017' };

const member = (host: string, more: Partial<ReplicaMember>): ReplicaMember => ({
  host,
  isReachable: true,
  isSelf: false,
  isHidden: false,
  ...more
});
const REPLICA_SET: ReplicaSetTopology = {
  kind: 'replicaSet',
  version: '8.0.4',
  name: 'rs0',
  hasPrimary: true,
  election: { atMs: 0, reason: 'priorityTakeover' },
  oplog: read({ firstMs: 0, lastMs: 3_600_000, usedBytes: 1024, maxBytes: 2048 }),
  members: [
    member('a:1', { state: 'PRIMARY', isSelf: true, uptimeSecs: 90_000, priority: 2, votes: 1 }),
    member('b:1', { state: 'SECONDARY', lagSecs: 12, syncSource: 'a:1', priority: 1, votes: 1 }),
    member('c:1', { state: 'SECONDARY', isHidden: true, delaySecs: 3_600, priority: 0, votes: 0 }),
    member('d:1', { state: 'DOWN', isReachable: false, problem: 'Connection refused' })
  ]
};

const collectionOf = (name: string, more: Partial<ShardedCollection> = {}): ShardedCollection => ({
  database: 'shop',
  collection: name,
  key: [{ field: 'region', direction: 'hashed' }],
  isUnique: false,
  isTimeSeries: false,
  isBalancingOff: false,
  chunks: [
    { shard: 's1', count: 3 },
    { shard: 's2', count: 1 }
  ],
  ...more
});
const shard = (name: string) => ({
  name,
  replicaSet: name,
  hosts: [`${name}-a:1`],
  zones: [],
  isDraining: false
});
const SHARDED: ShardedTopology = {
  kind: 'sharded',
  version: '8.0.4',
  balancer: read({ isOn: true, isRunning: false, window: { start: '23:00', stop: '6:00' } }),
  shards: read([shard('s1'), { ...shard('s2'), isDraining: true }]),
  collections: read({ items: [collectionOf('orders', { isBalancingOff: true })], total: 1 }),
  zones: read({
    zones: [{ name: 'EU', shards: ['s1'], ranges: [{ namespace: 'shop.orders', count: 2 }] }],
    isCut: false
  }),
  databases: read({
    items: ['a', 'b', 'c'].map((name, n) => ({ name, primaryShard: n === 1 ? 's2' : 's1' })),
    total: 2_431
  }),
  routers: read({
    items: [
      { host: 'r1:1', version: '8.0.4', isAlive: true, uptimeSecs: 60, lastSeenMs: 1 },
      { host: 'r2:1', isAlive: false }
    ],
    total: 2
  })
};

type Op = Parameters<typeof callMongo>[1];
let answers: Partial<Record<Op, () => unknown>>;
const callsOf = (op: Op) => vi.mocked(callMongo).mock.calls.filter(([, called]) => called === op);

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.clearAllMocks();
  connection.status = 'connected';
  answers = {
    'mongo.topology': () => STANDALONE,
    'mongo.shardData': () => ({
      collections: [
        read([
          { shard: 's1', dataBytes: 3072 },
          { shard: 's2', dataBytes: 1024 }
        ])
      ]
    })
  };
  vi.mocked(callMongo).mockImplementation(
    async (_connectionId, op) => (await answers[op]?.()) as never
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setVisibility('visible');
});

const tab = ({
  isActive = true,
  refreshSecs
}: { isActive?: boolean; refreshSecs?: number } = {}) => (
  <StrictMode>
    <MongoTopologyTab tabId="t" isActive={isActive} payload={{ connectionId: 'c1', refreshSecs }} />
  </StrictMode>
);

async function show(topology: MongoTopology, testId: string) {
  answers['mongo.topology'] = () => topology;
  render(tab());
  return within(await screen.findByTestId(testId));
}

const text = (testId: string) => screen.getByTestId(testId).textContent;
async function detailsOf(cell: string) {
  fireEvent.doubleClick(screen.getAllByText(cell)[0]);
  return (await screen.findByTestId('mongo-topology-details')).textContent;
}

describe('a standalone server', () => {
  it('says that it is one, with its version and host', async () => {
    render(tab());
    const text = (await screen.findByTestId('mongo-topology-standalone')).textContent;
    expect(text).toContain('db:27017 is a standalone server that runs MongoDB 8.0.4.');
  });
});

describe('a replica set', () => {
  it('shows each member with its state in words', async () => {
    await show(REPLICA_SET, 'mongo-topology-replica-set');
    expect(screen.getByTestId('mongo-topology-headline').textContent).toBe(
      'Replica set rs0, MongoDB 8.0.4'
    );
    expect(text('mongo-topology-member-list')).toMatch(
      /a:1.*Primary.*Reachable.*1 d 1 h.*answered.*b:1.*Secondary.*12 s.*a:1.*c:1.*hidden, delayed by 1 h.*d:1.*Down.*Not reachable.*Connection refused/
    );
    expect(await detailsOf('c:1')).toMatch(/Hidden: programs.*Kept 1 h behind/);
    expect(await detailsOf('d:1')).toMatch(/Down.*Not reachable.*Connection refused/);
    expect(screen.getByTestId('mongo-topology-members').textContent).toContain(
      '4, 1 not reachable'
    );
    expect(screen.queryByTestId('mongo-topology-no-primary')).toBeNull();
  });

  it('shows the last election and what the oplog covers', async () => {
    await show(REPLICA_SET, 'mongo-topology-replica-set');
    expect(screen.getByTestId('mongo-topology-election').textContent).toContain(
      'because a member with a higher priority took over'
    );
    const oplog = screen.getByTestId('mongo-topology-oplog').textContent;
    expect(oplog).toContain('Covers 1 h');
    expect(oplog).toContain('1 KB of 2 KB used');
  });

  it('says what is missing without the privilege, and calls no member healthy', async () => {
    const members = [member('a:1', { state: 'PRIMARY' }), member('b:1', {})];
    const partial = { ...REPLICA_SET, members, oplog: refused, election: undefined };
    await show(
      { ...partial, statusProblem: 'No status.', configProblem: 'No config.' },
      'mongo-topology-replica-set'
    );
    const section = screen.getByTestId('mongo-topology-members').textContent;
    expect(section).toContain(
      'No status. Without it, health, uptime and lag are not known, and hidden'
    );
    expect(section).toContain('No config.');
    expect(section).not.toContain('Reachable');
    expect(text('mongo-topology-member-list')).toMatch(/b:1.*Not known/);
    expect(screen.queryByTestId('mongo-topology-election')).toBeNull();
    expect(screen.getByTestId('mongo-topology-oplog').textContent).toContain('clusterMonitor');
  });

  it('warns when there is no primary', async () => {
    await show(
      { ...REPLICA_SET, hasPrimary: false, election: undefined },
      'mongo-topology-no-primary'
    );
  });
});

describe('a sharded cluster', () => {
  it('shows balancer, shards, zones, databases and routers', async () => {
    await show(SHARDED, 'mongo-topology-sharded');
    expect(text('mongo-topology-balancer')).toMatch(/On.*Not running now.*between 23:00 and 6:00/);
    expect(text('mongo-topology-shards-list')).toMatch(/s1.*In use.*s1-a:1.*s2.*Being removed/);
    expect(text('mongo-topology-zones')).toMatch(/EU.*s1.*shop\.orders: 2/);
    expect(text('mongo-topology-databases')).toContain('The first 3 of 2,431');
    expect(text('mongo-topology-databases-list')).toMatch(/s1.*2.*a, c.*s2.*1.*b/);
    expect(text('mongo-topology-routers')).toMatch(/r1:1.*Running.*r2:1.*No longer reports/);
    expect(await detailsOf('a, c')).toBe('Databasesac');
  });

  it('draws the spread of chunks and data as bars beside the numbers', async () => {
    await show(SHARDED, 'mongo-topology-sharded');
    await screen.findByText('s1 3 KB (75%), s2 1 KB (25%)');
    const list = within(screen.getByTestId('mongo-topology-collections-list'));
    for (const cell of [
      'shop.orders',
      '{ region: hashed }',
      'not balanced',
      's1 3 (75%), s2 1 (25%)'
    ])
      expect(list.getByText(cell)).toBeTruthy();
    const parts = (of: string) =>
      [...list.getByTestId(`mongo-spread-${of}`).children].map(
        part => (part as HTMLElement).style.flexGrow
      );
    expect(parts('chunks')).toEqual(['0.75', '0.25']);
    expect(parts('data')).toEqual(['0.75', '0.25']);

    expect(await detailsOf('shop.orders')).toMatch(/3 chunks, 75%3 KB, 75%.*1 chunk, 25%1 KB, 25%/);
    const widths = (of: string) =>
      screen.getAllByTestId(`mongo-share-${of}`).map(({ style }) => style.width);
    expect(widths('chunks')).toEqual(['75.0%', '25.0%']);
    expect(widths('data')).toEqual(['75.0%', '25.0%']);
  });

  it('filters every list', async () => {
    await show(SHARDED, 'mongo-topology-sharded');
    fireEvent.change(screen.getByTestId('mongo-topology-filter'), { target: { value: 'r2' } });
    expect(text('mongo-topology-routers')).not.toContain('r1:1');
    expect(text('mongo-topology-routers')).toContain('r2:1');
    expect(text('mongo-topology-shards')).toContain('Nothing matches the filter.');
    await act(async () => {});
  });

  it('gives each part its own reason', async () => {
    const { kind, version } = SHARDED;
    const parts = { routers: refused, shards: refused, balancer: refused, zones: refused };
    await show(
      { kind, version, ...parts, collections: refused, databases: refused },
      'mongo-topology-sharded'
    );
    expect(screen.getAllByTestId('mongo-topology-problem')).toHaveLength(6);
    expect(callsOf('mongo.shardData')).toEqual([]);
  });

  it('measures the first collections, and all of them only when asked', async () => {
    const items = Array.from({ length: 30 }, (_, n) => collectionOf(`c${n}`));
    await show({ ...SHARDED, collections: read({ items, total: 900 }) }, 'mongo-topology-sharded');
    expect(screen.getByTestId('mongo-topology-collections').textContent).toContain(
      'The first 30 of 900'
    );
    const measured = () => {
      const request = callsOf('mongo.shardData').at(-1)?.[2] as
        { collections: unknown[] } | undefined;
      return request?.collections.length;
    };
    await waitFor(() => expect(measured()).toBe(20));
    fireEvent.click(screen.getByTestId('mongo-topology-measure-all'));
    expect(measured()).toBe(30);
    await act(async () => {});
  });

  it('shows the fullest of many shards first, and the others on request', async () => {
    answers['mongo.shardData'] = () => ({ collections: [refused] });
    const names = Array.from({ length: 20 }, (_, n) => `shard${String(n).padStart(2, '0')}`);
    const chunks = names.map((name, n) => ({ shard: name, count: n }));
    const many = { items: [collectionOf('orders', { chunks })], total: 1 };
    await show(
      { ...SHARDED, shards: read(names.map(shard)), collections: read(many) },
      'mongo-topology-sharded'
    );
    await screen.findByText(/^shard19 19 \(10%\), .*, 16 more$/);
    await detailsOf('shop.orders');
    const shown = () =>
      screen.getAllByTestId('mongo-topology-spread').map(({ dataset }) => dataset.shard);
    expect(shown()).toHaveLength(8);
    expect(shown()[0]).toBe('shard19');
    fireEvent.click(screen.getByTestId('mongo-topology-all-shards'));
    expect(shown()).toEqual(expect.arrayContaining(names));
    await act(async () => {});
  });
});

describe('reading again', () => {
  const reads = () => callsOf('mongo.topology').length;
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('stops the first of the two reads of StrictMode, and reads again on Refresh', async () => {
    render(tab());
    const stopped = callsOf('mongo.topology').map(([, , , options]) => options?.signal?.aborted);
    expect(stopped).toEqual([true, false]);
    await screen.findByTestId('mongo-topology-standalone');
    const before = reads();
    fireEvent.click(screen.getByTestId('mongo-topology-refresh'));
    await act(async () => {});
    expect(reads()).toBe(before + 1);
  });

  it('does not go on by itself unless it is asked to', async () => {
    vi.useFakeTimers();
    render(tab());
    await pass(0);
    const before = reads();
    await pass(600_000);
    expect(reads()).toBe(before);
  });

  it('stops in the background, in a hidden window and without a connection', async () => {
    vi.useFakeTimers();
    const view = render(tab({ refreshSecs: 10 }));
    await pass(0);
    const start = reads();
    await pass(10_000);
    expect(reads()).toBe(start + 1);

    view.rerender(tab({ refreshSecs: 10, isActive: false }));
    await pass(60_000);
    expect(reads()).toBe(start + 1);
    // Back after longer than the interval, it is read at once.
    view.rerender(tab({ refreshSecs: 10 }));
    await pass(0);
    expect(reads()).toBe(start + 2);

    act(() => setVisibility('hidden'));
    await pass(60_000);
    expect(reads()).toBe(start + 2);
    act(() => setVisibility('visible'));
    await pass(0);
    expect(reads()).toBe(start + 3);

    connection.status = 'disconnected';
    view.rerender(tab({ refreshSecs: 10 }));
    await pass(60_000);
    expect(reads()).toBe(start + 3);
    expect(screen.getByTestId('mongo-topology-disconnected').textContent).toContain('read before');
  });

  it('stops for good when the tab closes', async () => {
    vi.useFakeTimers();
    const view = render(tab({ refreshSecs: 5 }));
    await pass(0);
    const before = reads();
    view.unmount();
    await pass(60_000);
    expect(reads()).toBe(before);
  });

  it('keeps the last answer when a read fails, and goes on trying', async () => {
    vi.useFakeTimers();
    render(tab({ refreshSecs: 5 }));
    await pass(0);
    answers['mongo.topology'] = () => Promise.reject(new Error('The server did not answer.'));
    await pass(5_000);
    expect(screen.getByTestId('mongo-topology-error').textContent).toContain('did not answer');
    expect(screen.getByTestId('mongo-topology-standalone')).toBeTruthy();
    answers['mongo.topology'] = () => STANDALONE;
    await pass(5_000);
    expect(screen.queryByTestId('mongo-topology-error')).toBeNull();
  });

  it('offers a retry when nothing was read yet', async () => {
    answers['mongo.topology'] = () => Promise.reject(new Error('The server did not answer.'));
    render(tab());
    await screen.findByTestId('mongo-topology-error');
    answers['mongo.topology'] = () => STANDALONE;
    fireEvent.click(screen.getByText('Retry'));
    await screen.findByTestId('mongo-topology-standalone');
  });
});

describe('opening', () => {
  it('leads to the Insights of the database it was opened from', async () => {
    render(
      <StrictMode>
        <MongoTopologyTab tabId="t" isActive payload={{ connectionId: 'c1', database: 'shop' }} />
      </StrictMode>
    );
    fireEvent.click(await screen.findByTestId('mongo-topology-insights'));
    expect(openTab).toHaveBeenCalledWith(
      'mongo-insights',
      { connectionId: 'c1', database: 'shop' },
      expect.anything()
    );
    await screen.findByTestId('mongo-topology-standalone');
  });

  it('opens one tab for a connection, whichever database it is opened from', () => {
    expect(openTopologyTab('c1', 'shop')).toBe('new-tab');
    expect(openTab).toHaveBeenCalledWith(
      'mongo-topology',
      { connectionId: 'c1', database: 'shop' },
      { title: 'Topology', connectionId: 'c1', database: 'shop' }
    );
    const open = { tabId: 'open', title: 'Topology', kind: 'mongo-topology' as const };
    vi.mocked(listTabs).mockReturnValueOnce([{ ...open, payload: { connectionId: 'c1' } }]);
    expect(openTopologyTab('c1', 'admin')).toBe('open');
    expect(focusTab).toHaveBeenCalledWith('open');
    expect(openTab).toHaveBeenCalledTimes(1);
  });
});
