// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { confirm: vi.fn(), prompt: vi.fn(), alert: vi.fn() }
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { hostDialogs } from '@host/renderer/dialogs';
import { focusTab, listTabs, openTab, updateTabPayload } from '@host/renderer/tabs';
import type {
  MongoDatabaseInsights,
  MongoOperationsResult,
  MongoServerLogResult,
  MongoSlowOperationsResult,
  ProfilerStatus,
  ServerSample
} from '@ext/dialect-mongodb/shared/insightsOps';
import type { ServerOperation } from '@ext/dialect-mongodb/shared/serverOperations';
import { callMongo } from '../mongo.api';
import { MongoTelemetryProvider } from '../telemetry';
import {
  MONGO_INSIGHTS_TAB_KIND,
  MONGO_LOGS_TAB_KIND,
  openServerTab,
  type LogsView
} from './insightsTabKinds';
import { MongoInsightsTab } from './MongoInsightsTab';
import { MongoLogsTab } from './MongoLogsTab';

const refused = (problem: string) => ({ kind: 'refused', problem }) as const;
const read = <T,>(value: T) => ({ kind: 'read', value }) as const;
const listOf = <T,>(...items: T[]) => read({ items, total: items.length });

const SAMPLE: ServerSample = {
  host: 'a:1',
  pid: 1,
  isRouter: false,
  atMs: 1_000,
  uptimeMs: 90_000_000,
  connections: { current: 5, available: 95, active: 2 },
  operations: { query: 0, getmore: 0, insert: 0, update: 0, delete: 0, command: 0 },
  network: { bytesIn: 0, bytesOut: 0, requests: 0 },
  residentBytes: 1024 * 1024,
  cache: { maxBytes: 1000, usedBytes: 250, dirtyBytes: 0, pagesRead: 0, pagesRequested: 0 },
  queues: { readers: 1, writers: 2 },
  asserts: { user: 3, warning: 0, server: 0 }
};
const index = (name: string, operations: number) => ({
  collection: 'orders',
  name,
  key: '{ city: 1 }',
  operations,
  sinceMs: 0,
  hosts: ['a:1'],
  isUnique: false,
  isTtl: false,
  isBuilding: false
});
const DATABASE: MongoDatabaseInsights = {
  kind: 'replicaSet',
  totals: read({
    collections: 1,
    views: 0,
    documents: 1234,
    dataBytes: 2048,
    storageBytes: 1024,
    indexes: 3,
    indexBytes: 512
  }),
  collections: listOf({
    collection: 'orders',
    documents: 1234,
    dataBytes: 2048,
    storageBytes: 1024,
    indexBytes: 512,
    indexSizes: { used_1: 256, unused_1: 128 }
  }),
  indexes: read([index('_id_', 0), index('used_1', 7), index('unused_1', 0)])
};

const VALUE = 'Lovelace';
const operation = (more: Partial<ServerOperation> = {}): ServerOperation => ({
  opId: '4711',
  owner: 'user',
  name: 'find',
  namespace: 'shop.orders',
  text: `{ find: "orders", filter: { name: "${VALUE}" } }`,
  user: 'ada',
  durationMs: 12_500,
  isWaitingForLock: false,
  isQueued: false,
  isStopping: false,
  isWrite: false,
  ...more
});
const running = (
  operations: ServerOperation[],
  more: Partial<MongoOperationsResult> = {}
): MongoOperationsResult => ({ isRouter: false, operations: listOf(...operations), ...more });

const OFF: ProfilerStatus = { level: 0, slowMs: 100, sampleRate: 1, hasFilter: false };
const slowResult = (
  status: ProfilerStatus,
  more: Partial<Extract<MongoSlowOperationsResult, { kind: 'read' }>> = {}
): MongoSlowOperationsResult => ({
  kind: 'read',
  status: read(status),
  operations: listOf(),
  member: 'a:1',
  ...more
});

type Op = Parameters<typeof callMongo>[1];
let answers: Partial<Record<Op, () => unknown>>;
const callsOf = (op: Op) => vi.mocked(callMongo).mock.calls.filter(([, called]) => called === op);
const signalsOf = (op: Op) => callsOf(op).map(([, , , options]) => options?.signal);

function questionAsked() {
  const [options] = vi.mocked(hostDialogs.confirm).mock.calls[0];
  if (typeof options === 'string') throw new Error('Asked without options');
  return options;
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.clearAllMocks();
  connection.status = 'connected';
  answers = {
    'mongo.serverStatus': () => read(SAMPLE),
    'mongo.databaseInsights': () => DATABASE,
    'mongo.currentOp': () => running([operation()]),
    'mongo.killOp': () => ({ outcome: 'sent' }),
    'mongo.slowOperations': () => slowResult(OFF),
    'mongo.setProfiling': () => ({ slowMs: 100, isPutBack: true }),
    'mongo.serverLog': (): MongoServerLogResult => ({ isRouter: false, lines: listOf() })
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

const target = { connectionId: 'c1', database: 'shop' };
const insights = ({ isActive = true }: { isActive?: boolean } = {}) => (
  <StrictMode>
    <MongoInsightsTab tabId="t" isActive={isActive} payload={target} />
  </StrictMode>
);
const logs = (view: LogsView, { isActive = true }: { isActive?: boolean } = {}) => (
  <StrictMode>
    <MongoLogsTab tabId="t" isActive={isActive} payload={{ ...target, view }} />
  </StrictMode>
);
const openDetails = async (cell: string | RegExp) =>
  fireEvent.doubleClick(await screen.findByText(cell));
const openMenuOf = async (cell: string) => fireEvent.contextMenu(await screen.findByText(cell));
const openProfiler = async () => fireEvent.click(await screen.findByTestId('mongo-profiler-open'));
async function choose(testId: string, item: string) {
  fireEvent.click(await screen.findByTestId(testId));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}
const textOf = async (testId: string) => (await screen.findByTestId(testId)).textContent;

describe('Insights', () => {
  it('shows the state of the server, and what it is of', async () => {
    render(insights());
    expect(await textOf('mongo-insights-connections')).toContain('52 at work, 95 more possible');
    expect(await textOf('mongo-insights-cache')).toContain('25%');
    expect(await textOf('mongo-insights-queues')).toContain('31 reads, 2 writes');
    expect(await textOf('mongo-insights-scope')).toContain('this one server');
    expect(await textOf('mongo-insights-server')).toContain('up 1 d 1 h');
  });

  it('shows operations per second once there are two samples', async () => {
    vi.useFakeTimers();
    let samples = 0;
    answers['mongo.serverStatus'] = () => {
      const n = samples++;
      return read({
        ...SAMPLE,
        atMs: n * 1_000,
        uptimeMs: SAMPLE.uptimeMs + n * 1_000,
        operations: { ...SAMPLE.operations, insert: n * 40 }
      });
    };
    render(insights());
    await act(() => vi.advanceTimersByTimeAsync(0));
    screen.getByTestId('mongo-insights-no-rates');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByTestId('mongo-insights-operations').textContent).toContain('Inserts40');
  });

  it('puts unused indexes first, and says who counted and since when', async () => {
    render(insights());
    const list = await screen.findByTestId('mongo-insights-index-list');
    expect(list.textContent).toMatch(/unused_1.*Never.*_id_.*0 times.*used_1.*7 times/);
    expect(await textOf('mongo-insights-counted-by')).toMatch(/Each member.*unique.*TTL/);
    expect(await textOf('mongo-insights-indexes')).toContain('1 of 3 never used');
    await openDetails('unused_1');
    const details = await textOf('mongo-insights-details');
    expect(details).toContain(new Date(0).toLocaleString());
    expect(details).toMatch(/Counted bya:1.*128 B/);
  });

  it('shows the size of each index in the details of a collection', async () => {
    answers['mongo.databaseInsights'] = () => ({ ...DATABASE, indexes: refused('No.') });
    render(insights());
    await openDetails('orders');
    expect(await textOf('mongo-insights-details')).toMatch(/Documents1,234.*used_1256 B/);
  });

  it('filters both lists', async () => {
    render(insights());
    await screen.findByTestId('mongo-insights-index-list');
    fireEvent.change(screen.getByTestId('mongo-insights-filter'), { target: { value: 'unused' } });
    expect(screen.getByTestId('mongo-insights-collection-list-empty')).toBeTruthy();
    const list = within(screen.getByTestId('mongo-insights-index-list'));
    expect(list.getByText('unused_1')).toBeTruthy();
    expect(list.queryByText('_id_')).toBeNull();
  });

  it('says what a router cannot tell', async () => {
    const { cache: _cache, queues: _queues, ...router } = SAMPLE;
    answers['mongo.serverStatus'] = () => read({ ...router, isRouter: true });
    render(insights());
    expect(await textOf('mongo-insights-scope')).toMatch(/router.*no cache, no locks/);
    expect(screen.queryByTestId('mongo-insights-cache')).toBeNull();
  });

  it('explains each part that the user may not see, and shows the others', async () => {
    answers['mongo.serverStatus'] = () => refused('It needs the role "clusterMonitor".');
    answers['mongo.databaseInsights'] = () => ({
      ...DATABASE,
      indexes: refused('It needs "dbAdmin".')
    });
    render(insights());
    expect(await textOf('mongo-insights-server')).toContain('clusterMonitor');
    await waitFor(async () =>
      expect(await textOf('mongo-insights-indexes')).toContain('It needs "dbAdmin".')
    );
    expect(await textOf('mongo-insights-documents')).toContain('1,234');
  });

  it('is read as often as the footer says', async () => {
    render(insights());
    await choose('mongo-insights-interval', 'Every 30 Seconds');
    const [, , update] = vi.mocked(updateTabPayload).mock.calls[0];
    expect((update as (previous: object) => object)(target)).toEqual({
      ...target,
      refreshSecs: 30
    });
  });

  it('leads to the Topology tab', async () => {
    render(insights());
    fireEvent.click(screen.getByTestId('mongo-insights-topology'));
    expect(openTab).toHaveBeenCalledWith('mongo-topology', target, expect.anything());
    await screen.findByTestId('mongo-insights-connections');
  });
});

describe('polling', () => {
  const samples = () => callsOf('mongo.serverStatus').length;
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('reads the state again and again, but the sizes only once', async () => {
    vi.useFakeTimers();
    render(insights());
    await pass(0);
    const atFirst = samples();
    const sizes = callsOf('mongo.databaseInsights').length;
    await pass(5_000);
    await pass(5_000);
    expect(samples()).toBe(atFirst + 2);
    expect(callsOf('mongo.databaseInsights')).toHaveLength(sizes);
  });

  it('never has two reads at once, however slow the server is', async () => {
    vi.useFakeTimers();
    answers['mongo.serverStatus'] = () => new Promise(() => {});
    render(insights());
    await pass(60_000);
    // StrictMode mounts twice; the first read of the two was stopped.
    const open = signalsOf('mongo.serverStatus').filter(signal => !signal?.aborted);
    expect(open).toHaveLength(1);
  });

  it('stops in the background, and stops what it was reading', async () => {
    vi.useFakeTimers();
    const { rerender } = render(insights());
    await pass(0);
    answers['mongo.serverStatus'] = () => new Promise(() => {});
    await pass(5_000);
    rerender(insights({ isActive: false }));
    expect(signalsOf('mongo.serverStatus').at(-1)?.aborted).toBe(true);
    const before = samples();
    await pass(60_000);
    expect(samples()).toBe(before);
    answers['mongo.serverStatus'] = () => read(SAMPLE);
    rerender(insights());
    await pass(0);
    expect(samples()).toBe(before + 1);
  });

  it('stops while the window is hidden', async () => {
    vi.useFakeTimers();
    render(insights());
    await pass(0);
    const before = samples();
    act(() => setVisibility('hidden'));
    await pass(60_000);
    expect(samples()).toBe(before);
    act(() => setVisibility('visible'));
    await pass(0);
    expect(samples()).toBe(before + 1);
  });

  it('stops when the connection closes, and keeps what was read', async () => {
    vi.useFakeTimers();
    const { rerender } = render(insights());
    await pass(0);
    const before = samples();
    connection.status = 'disconnected';
    rerender(insights());
    await pass(60_000);
    expect(samples()).toBe(before);
    expect(screen.getByTestId('mongo-insights-disconnected')).toBeTruthy();
    expect(screen.getByTestId('mongo-insights-connections')).toBeTruthy();
  });

  it('does not ask again for what is refused', async () => {
    vi.useFakeTimers();
    answers['mongo.serverStatus'] = () => refused('No.');
    render(insights());
    await pass(0);
    const before = samples();
    await pass(60_000);
    expect(samples()).toBe(before);
  });

  it('says so when a read fails, and goes on', async () => {
    vi.useFakeTimers();
    render(insights());
    await pass(0);
    answers['mongo.serverStatus'] = () => Promise.reject(new Error('The server did not answer.'));
    await pass(5_000);
    expect(screen.getByTestId('mongo-insights-error').textContent).toContain('did not answer');
    answers['mongo.serverStatus'] = () => read(SAMPLE);
    await pass(5_000);
    expect(screen.queryByTestId('mongo-insights-error')).toBeNull();
  });

  it('reads only the view that is open', async () => {
    render(logs('running'));
    await screen.findByText('find on shop.orders');
    expect(callsOf('mongo.slowOperations')).toHaveLength(0);
    expect(callsOf('mongo.serverLog')).toHaveLength(0);
  });
});

describe('Running now', () => {
  it('shows who does what, for how long, and what it waits for', async () => {
    answers['mongo.currentOp'] = () =>
      running([operation({ isWaitingForLock: true, planSummary: 'IXSCAN { a: 1 }' })]);
    render(logs('running'));
    await openDetails('find on shop.orders');
    expect(await textOf('mongo-running-operations')).toMatch(
      /find on shop\.orders.*Lovelace.*13 s.*Waiting for a lock.*IXSCAN/
    );
    expect(await textOf('mongo-running-details')).toMatch(
      /Waiting for a lock.*13 s.*IXSCAN.*ada.*4711.*Lovelace/
    );
  });

  it("hides the server's own work until it is asked for, and never offers to stop it", async () => {
    answers['mongo.currentOp'] = () =>
      running([
        operation({ opId: '1', owner: 'darang', stopRefusal: 'Darang started it.' }),
        operation({ opId: '2', owner: 'server', stopRefusal: 'The server started it.' })
      ]);
    render(logs('running'));
    expect(await screen.findAllByText('find on shop.orders')).toHaveLength(1);
    expect(await textOf('mongo-screen-footer-text')).toContain("1 of the server's own are hidden");
    fireEvent.click(screen.getByTestId('mongo-running-background'));
    const cells = screen.getAllByText('find on shop.orders');
    expect(cells).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Stop Operation/ })).toBeNull();
    fireEvent.doubleClick(cells[1]);
    expect(await textOf('mongo-running-details')).toContain('The server started it.');
    expect(screen.queryByTestId('mongo-running-stop')).toBeNull();
  });

  it('stops an operation after a question that names it but shows none of its values', async () => {
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(logs('running'));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop Operation 4711…' }));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    const { message, isDangerous } = questionAsked();
    expect(message).toMatch(/4711 \(find on shop\.orders, started by ada, running for 13 s\)/);
    expect(message).not.toContain(VALUE);
    expect(isDangerous).toBe(true);
    expect(callsOf('mongo.killOp')).toHaveLength(0);

    const reads = callsOf('mongo.currentOp').length;
    await openMenuOf('find on shop.orders');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Stop Operation…' }));
    expect(await textOf('mongo-running-outcome')).toContain('told to stop operation 4711');
    expect(callsOf('mongo.killOp')[0][2]).toEqual({ opId: '4711' });
    await waitFor(() => expect(callsOf('mongo.currentOp').length).toBeGreaterThan(reads));
  });

  it.each([
    ['a write', false, '4711', /already changed stays changed\.$/],
    ['a write of a router', true, '4711', /can go on there\.$/],
    ['a write on a shard', true, 's1:4711', /already changed stays changed\.$/]
  ])('warns before it stops %s', async (_what, isRouter, opId, warning) => {
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    answers['mongo.currentOp'] = () =>
      running([operation({ opId, isWrite: true, name: 'update' })], { isRouter });
    render(logs('running'));
    await openDetails(/ on shop\.orders/);
    fireEvent.click(screen.getByTestId('mongo-running-stop'));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalled());
    expect(questionAsked().message).toMatch(warning);
  });

  it('shows why a stop was refused', async () => {
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    answers['mongo.killOp'] = () => Promise.reject(new Error('It needs the privilege "killop".'));
    render(logs('running'));
    await openDetails(/ on shop\.orders/);
    fireEvent.click(screen.getByTestId('mongo-running-stop'));
    expect(await textOf('mongo-running-outcome')).toContain('killop');
  });

  it('offers no stop on a read-only connection', async () => {
    answers['mongo.currentOp'] = () =>
      running([operation()], { stopRefusal: 'This connection is read-only.' });
    render(logs('running'));
    await screen.findByText('find on shop.orders');
    expect(screen.queryByRole('button', { name: /^Stop Operation/ })).toBeNull();
    screen.getByText(/read-only/);
    await openMenuOf('find on shop.orders');
    const item = await screen.findByRole<HTMLButtonElement>('menuitem', { name: /Stop/ });
    expect(item.disabled || item.getAttribute('aria-disabled') === 'true').toBe(true);
  });

  it('says when only the own operations are listed, and what the others need', async () => {
    answers['mongo.currentOp'] = () =>
      running([operation()], { ownOnlyReason: 'It needs the privilege "inprog".' });
    render(logs('running'));
    await screen.findByText(/Only your own operations are listed\..*inprog/);
  });
});

describe('Slow operations', () => {
  it('explains that the profiler is off, and turns it on after saying what it costs', async () => {
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(logs('slow'));
    await openProfiler();
    expect(await textOf('mongo-profiler')).toContain('The profiler is off for this database');
    fireEvent.change(screen.getByTestId('mongo-profiler-threshold'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('mongo-profiler-on'));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(questionAsked().message).toMatch(
      /20 ms or longer in "shop".*one more write.*with the values in them.*all databases.*Only a:1/
    );
    expect(callsOf('mongo.setProfiling')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('mongo-profiler-on'));
    await waitFor(() => expect(callsOf('mongo.setProfiling')).toHaveLength(1));
    expect(callsOf('mongo.setProfiling')[0][2]).toEqual({ database: 'shop', slowMs: 20 });
  });

  it('asks nothing for a threshold that is none', async () => {
    render(logs('slow'));
    await openProfiler();
    const input = await screen.findByTestId('mongo-profiler-threshold');
    fireEvent.change(input, { target: { value: '1.5' } });
    fireEvent.click(screen.getByTestId('mongo-profiler-on'));
    expect(await textOf('mongo-profiler-error')).toContain('whole number');
    expect(hostDialogs.confirm).not.toHaveBeenCalled();
  });

  it('shows what was recorded, and turns the profiler off', async () => {
    answers['mongo.slowOperations'] = () =>
      slowResult(
        { ...OFF, level: 1, slowMs: 5 },
        {
          operations: listOf({
            name: 'find',
            namespace: 'shop.orders',
            text: '{ find: "orders" }',
            durationMs: 1_500,
            documentsExamined: 5_000,
            returned: 3,
            planSummary: 'COLLSCAN',
            isCollectionScan: true,
            sortsInMemory: false
          })
        }
      );
    render(logs('slow'));
    await openProfiler();
    expect(await textOf('mongo-slow-operations')).toMatch(
      /find on shop\.orders.*1\.5 s.*Reads the whole collection.*COLLSCAN.*5,000.*3/
    );
    fireEvent.click(screen.getByTestId('mongo-profiler-off'));
    await waitFor(() => expect(callsOf('mongo.setProfiling')).toHaveLength(1));
    expect(callsOf('mongo.setProfiling')[0][2]).toEqual({ database: 'shop', slowMs: undefined });
  });

  it('says what became of the threshold after the profiler is off', async () => {
    const turnOff = async (set: { slowMs: number; isPutBack: boolean }) => {
      let level = 1;
      answers['mongo.slowOperations'] = () => slowResult({ ...OFF, level, slowMs: 5 });
      answers['mongo.setProfiling'] = () => {
        level = 0;
        return set;
      };
      const { unmount } = render(logs('slow'));
      await openProfiler();
      fireEvent.click(await screen.findByTestId('mongo-profiler-off'));
      const note = await textOf('mongo-profiler-note');
      unmount();
      return note;
    };
    expect(await turnOff({ slowMs: 100, isPutBack: true })).toContain('100 ms again');
    expect(await turnOff({ slowMs: 5, isPutBack: false })).toContain('stays at 5 ms');
  });

  it('cannot be set on a read-only connection, and does not exist on a router', async () => {
    answers['mongo.slowOperations'] = () =>
      slowResult(OFF, { changeRefusal: 'This connection is read-only.' });
    const { unmount } = render(logs('slow'));
    await openProfiler();
    expect(await textOf('mongo-profiler')).toContain('read-only');
    expect(screen.queryByTestId('mongo-profiler-on')).toBeNull();
    unmount();
    answers['mongo.slowOperations'] = () => ({ kind: 'router' });
    render(logs('slow'));
    expect(await textOf('mongo-slow-router')).toContain('a router has no profiler');
  });

  it('says once which role is missing', async () => {
    const problem = 'It needs the role "dbAdmin" on this database.';
    answers['mongo.slowOperations'] = () => ({
      kind: 'read',
      status: refused(problem),
      operations: refused(problem)
    });
    render(logs('slow'));
    await waitFor(() => expect(screen.getAllByText(problem)).toHaveLength(1));
    expect(screen.queryByTestId('mongo-profiler-open')).toBeNull();
  });
});

describe('Server log', () => {
  it('shows lines, and asks for problems or startup warnings only', async () => {
    answers['mongo.serverLog'] = () => ({
      isRouter: false,
      member: 'a:1',
      lines: listOf({
        severity: 'warning',
        component: 'NETWORK',
        message: 'Slow',
        details: '{x:1}'
      })
    });
    render(logs('log'));
    expect(await textOf('mongo-log-lines')).toMatch(/Warning.*NETWORK.*Slow.*\{x:1\}/);
    expect(await textOf('mongo-screen-footer-text')).toContain('1 line in the log of a:1');
    await openDetails('Slow');
    expect(await textOf('mongo-log-details')).toMatch(/Warning.*NETWORK.*Slow.*\{x:1\}/);
    fireEvent.click(screen.getByTestId('mongo-log-problems'));
    await choose('mongo-log-name', 'Startup Warnings');
    await waitFor(() =>
      expect(callsOf('mongo.serverLog').at(-1)?.[2]).toEqual({
        log: 'startupWarnings',
        onlyProblems: true
      })
    );
  });

  it('names the role that is missing', async () => {
    answers['mongo.serverLog'] = () => ({
      isRouter: false,
      lines: refused('It needs the role "clusterMonitor".')
    });
    render(logs('log'));
    await screen.findByText(/clusterMonitor/);
  });
});

describe('what others may read of the tabs', () => {
  it('is no document value in the title and payload, which are saved and shown to the assistant', async () => {
    openServerTab(MONGO_LOGS_TAB_KIND, 'c1', 'shop');
    expect(openTab).toHaveBeenCalledWith(MONGO_LOGS_TAB_KIND, target, {
      title: 'Logs & Queries: shop',
      ...target
    });
    render(logs('running'));
    await screen.findByText('find on shop.orders');
    fireEvent.click(screen.getByRole('radio', { name: 'Server Log' }));
    const payloads = vi
      .mocked(updateTabPayload)
      .mock.calls.map(([, , update]) => (update as (previous: object) => object)(target));
    expect(payloads).toEqual([{ ...target, view: 'log' }]);
  });

  it('is nothing through the telemetry that the assistant and the host read', () => {
    const provider = new MongoTelemetryProvider();
    expect(provider.aiContextQueries).toBeNull();
    expect(provider.supportsTelemetry).toBe(false);
    expect(provider.supportsLogs).toBe(false);
  });
});

describe('opening a tab', () => {
  it('focuses the one this database has', () => {
    vi.mocked(listTabs).mockReturnValueOnce([{ tabId: 'open', payload: target }] as never);
    expect(openServerTab(MONGO_INSIGHTS_TAB_KIND, 'c1', 'shop')).toBe('open');
    expect(focusTab).toHaveBeenCalledWith('open');
    expect(openTab).not.toHaveBeenCalled();
  });
});
