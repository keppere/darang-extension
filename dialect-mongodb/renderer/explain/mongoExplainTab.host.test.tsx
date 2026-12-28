// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const connection = vi.hoisted(() => ({ status: 'connected' }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(() => Promise.resolve({ status: 'connected' }))
}));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { alert: vi.fn(), confirm: vi.fn() } }));
vi.mock('@host/renderer/uiState', () => ({
  writeHostClipboardText: vi.fn(() => Promise.resolve({ success: true }))
}));
vi.mock('@host/renderer/tabs', () => ({
  focusTab: vi.fn(),
  listTabs: vi.fn(() => []),
  openTab: vi.fn(() => 'new-tab'),
  updateTabPayload: vi.fn()
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { hostDialogs } from '@host/renderer/dialogs';
import { focusTab, listTabs, openTab, updateTabPayload } from '@host/renderer/tabs';
import { writeHostClipboardText } from '@host/renderer/uiState';
import { explainedQuery } from '@ext/dialect-mongodb/shared/explainOps';
import fixture from '@ext/dialect-mongodb/shared/explainPlan.fixture.json';
import type { MongoIndex, MongoListIndexesResult } from '@ext/dialect-mongodb/shared/indexOps';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { parseMongoScript } from '@ext/dialect-mongodb/shared/mongoScript';
import type { MongoCollectionInfo } from '@ext/dialect-mongodb/shared/ops';
import { callMongo } from '../mongo.api';
import { forgetExplain } from './explainMemory';
import { MongoExplainTab } from './MongoExplainTab';
import { openExplainTab, type MongoExplainTabPayload } from './explainTabKind';

const REPLIES: Record<string, string> = fixture;

function queryOf(text: string) {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const explained = explainedQuery(parsed.statements[0].command);
  if (!explained.ok) throw new Error(explained.reason);
  return explained.query;
}

/** A server's answer written in shell syntax. */
function replyOf(text: string): string {
  const parsed = parseMongoScript(`db.runCommand(${text})`);
  if (!parsed.ok || parsed.statements[0].command.kind !== 'runCommand') throw new Error(text);
  return writeEjson(parsed.statements[0].command.command);
}

function payloadOf(text: string, askId = 1): MongoExplainTabPayload {
  const query = queryOf(text);
  return { connectionId: 'c1', database: 'shop', collection: query.collection, query, askId };
}

const FIND = 'db.orders.find({ status: "open" }).sort({ at: -1 })';
const COLLSCAN = '{ queryPlanner: { winningPlan: { stage: "COLLSCAN" }, rejectedPlans: [] } }';

const INFO: MongoCollectionInfo = {
  kind: 'collection',
  isCapped: false,
  hasTransactions: false,
  optionsEjson: '{}'
};
const ID_INDEX: MongoIndex = {
  name: '_id_',
  keys: [{ field: '_id', direction: '1' }],
  isUnique: false,
  isSparse: false,
  isHidden: false,
  isBuilding: false
};
const LIST: MongoListIndexesResult = { indexes: [ID_INDEX] };

type Op = Parameters<typeof callMongo>[1];
interface Call {
  op: Op;
  req: Record<string, unknown>;
  signal?: AbortSignal;
}
let calls: Call[];
let answers: Partial<Record<Op, (req: Record<string, unknown>) => unknown>>;
const explains = () => calls.filter(({ op }) => op === 'mongo.explain');
const measured = () => explains().filter(({ req }) => req.mode === 'executionStats');

beforeEach(() => {
  vi.clearAllMocks();
  forgetExplain('t');
  connection.status = 'connected';
  calls = [];
  answers = {
    'mongo.explain': ({ mode }) => ({
      replyEjson:
        mode === 'executionStats' ? REPLIES['standalone.sort.executionStats'] : replyOf(COLLSCAN)
    }),
    'mongo.collectionInfo': () => INFO,
    'mongo.listIndexes': () => LIST
  };
  vi.mocked(callMongo).mockImplementation(async (_connectionId, op, req, { signal } = {}) => {
    calls.push({ op, req: { ...req }, signal });
    return (await answers[op]?.({ ...req })) as never;
  });
});
afterEach(cleanup);

const tab = (payload: MongoExplainTabPayload) => (
  <StrictMode>
    <MongoExplainTab tabId="t" isActive payload={payload} />
  </StrictMode>
);

async function openPlan(text = FIND) {
  const view = render(tab(payloadOf(text)));
  await screen.findByTestId('mongo-explain-plan');
  return view;
}

const stages = () =>
  screen.getAllByTestId('mongo-explain-stage').map(({ dataset }) => dataset.stage);
const openStage = (name: string) => fireEvent.doubleClick(screen.getByText(name));
const details = () => screen.getByTestId('mongo-explain-stage-details');
const button = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId);

describe('the plan', () => {
  it('opens without running the query, and aborts what the first of two mounts asked', async () => {
    await openPlan();
    expect(explains()).toHaveLength(2);
    expect(explains()[0].signal?.aborted).toBe(true);
    expect(measured()).toHaveLength(0);
    expect(screen.getByTestId('mongo-explain-query').textContent).toBe(FIND);
    expect(screen.getByTestId('mongo-explain-mode').textContent).toBe('Planned, not run');
    expect(stages()).toEqual(['COLLSCAN']);
    const flags = screen.getByTestId('mongo-explain-flags');
    expect(flags.textContent).toContain('Collection scan');
    expect(flags.querySelector('svg')).toBeTruthy();
  });

  it('shows the numbers of a query that ran', async () => {
    await openPlan();
    fireEvent.click(button('mongo-explain-measure'));
    const totals = await screen.findByTestId('mongo-explain-totals');
    expect(totals.textContent).toMatch(/Documents examined.*Documents returned.*Keys examined/s);
    expect(hostDialogs.confirm).not.toHaveBeenCalled();
    expect(measured()).toHaveLength(1);
    expect(screen.getByTestId('mongo-explain-mode').textContent).toBe('Ran and measured');
    expect(stages()).toEqual(['SORT', 'COLLSCAN']);
    openStage('SORT');
    expect(details().textContent).toMatch(/Sort in memory.*returned.*ms with the stages below/is);
  });

  it('shows the index, its bounds and a branch for each shard', async () => {
    answers['mongo.explain'] = () => ({
      replyEjson: REPLIES['sharded.ixscan.executionStats']
    });
    await openPlan();
    expect(stages()).toEqual(['SINGLE_SHARD', 'SHARD', 'FETCH', 'IXSCAN']);
    expect(screen.getByText('Shard s1')).toBeTruthy();
    openStage('IXSCAN');
    expect(details().textContent).toMatch(/Index\S+/);
    expect(screen.getByTestId('mongo-explain-bounds').textContent).toContain('[');
    expect(screen.getByTestId('mongo-explain-no-flags')).toBeTruthy();
  });

  it('praises no plan of a collection that is not there', async () => {
    const plan = { explainVersion: '1', queryPlanner: { winningPlan: { stage: 'EOF' } } };
    answers['mongo.explain'] = () => ({ replyEjson: JSON.stringify(plan) });
    await openPlan();
    expect(stages()).toEqual(['EOF']);
    expect(screen.queryByTestId('mongo-explain-no-flags')).toBeNull();
  });

  it('shows a stage it does not know by its name, and the plans that were rejected', async () => {
    answers['mongo.explain'] = () => ({
      replyEjson: replyOf(
        `{ queryPlanner: { winningPlan: { stage: "WARP_SCAN", speed: 9 },
           rejectedPlans: [{ stage: "COLLSCAN" }] } }`
      )
    });
    await openPlan();
    expect(screen.getByText('WARP_SCAN')).toBeTruthy();
    expect(screen.getByText('speed: 9')).toBeTruthy();
    expect(stages()).toEqual(['WARP_SCAN']);
    const toggle = button('mongo-explain-rejected-toggle');
    expect(toggle.textContent).toBe('Show 1 Rejected Plan');
    fireEvent.click(toggle);
    expect(stages()).toEqual(['WARP_SCAN', 'COLLSCAN']);
    expect(screen.getByText('Rejected plan 1')).toBeTruthy();
  });

  it('has the raw answer one click away', async () => {
    await openPlan();
    fireEvent.click(button('mongo-explain-view'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Raw Answer' }));
    const raw = screen.getByTestId('mongo-explain-raw');
    expect(raw.textContent).toContain('winningPlan: { stage: "COLLSCAN" }');
    fireEvent.click(button('mongo-explain-copy'));
    await screen.findByText('Copied');
    expect(vi.mocked(writeHostClipboardText).mock.calls[0][0]).toContain('winningPlan');
  });

  it('explains the next query in the same tab', async () => {
    const view = await openPlan();
    view.rerender(tab(payloadOf('db.orders.countDocuments({ total: 5 })', 2)));
    await waitFor(() =>
      expect(screen.getByTestId('mongo-explain-query').textContent).toContain('countDocuments')
    );
    await screen.findByTestId('mongo-explain-plan');
    expect(explains().at(-1)?.req).toMatchObject({ mode: 'queryPlanner', confirmed: false });
  });
});

describe('running the query', () => {
  it('is not offered for the filter of a write, and says why', async () => {
    await openPlan('db.orders.deleteMany({ status: "open" })');
    expect(button('mongo-explain-measure').disabled).toBe(true);
    expect(screen.getByTestId('mongo-explain-plan-only').textContent).toContain('deleteMany');
  });

  it('is not offered for a pipeline that writes', async () => {
    await openPlan('db.orders.aggregate([{ $match: { a: 1 } }, { $out: "copy" }])');
    expect(button('mongo-explain-measure').disabled).toBe(true);
    expect(screen.getByTestId('mongo-explain-plan-only').textContent).toContain('$out');
  });

  it('asks before the server runs JavaScript', async () => {
    await openPlan('db.orders.find({ $where: "this.a > 1" })');
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(button('mongo-explain-measure'));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(measured()).toHaveLength(0);
    fireEvent.click(button('mongo-explain-measure'));
    await waitFor(() => expect(measured()).toHaveLength(1));
    expect(measured()[0].req.confirmed).toBe(true);
  });

  it('stops on request, keeps the plan, and does not run again when the tab comes back', async () => {
    const view = await openPlan();
    answers['mongo.explain'] = () => new Promise(() => undefined);
    fireEvent.click(button('mongo-explain-measure'));
    fireEvent.click(await screen.findByTestId('mongo-explain-stop'));
    await screen.findByTestId('mongo-explain-stopped');
    expect(measured()[0].signal?.aborted).toBe(true);
    expect(stages()).toEqual(['COLLSCAN']);

    fireEvent.click(button('mongo-explain-measure'));
    await waitFor(() => expect(measured()).toHaveLength(2));
    view.unmount();
    expect(measured()[1].signal?.aborted).toBe(true);
    render(tab(payloadOf(FIND)));
    await screen.findByTestId('mongo-explain-stopped');
    expect(measured()).toHaveLength(2);
  });

  it('does not run again when a lost connection is back', async () => {
    const view = await openPlan();
    answers['mongo.explain'] = () => new Promise(() => undefined);
    fireEvent.click(button('mongo-explain-measure'));
    await waitFor(() => expect(measured()).toHaveLength(1));
    connection.status = 'disconnected';
    view.rerender(tab(payloadOf(FIND)));
    await screen.findByTestId('mongo-explain-disconnected');
    connection.status = 'connected';
    view.rerender(tab(payloadOf(FIND)));
    await screen.findByTestId('mongo-explain-stopped');
    expect(measured()).toHaveLength(1);
  });
});

describe('what can go wrong', () => {
  it('asks nothing until it is connected', () => {
    connection.status = 'disconnected';
    render(tab(payloadOf(FIND)));
    expect(screen.getByTestId('mongo-explain-disconnected').textContent).toContain('Connect');
    expect(calls).toHaveLength(0);
  });

  it('shows an error with a retry', async () => {
    const plan = answers['mongo.explain'];
    answers['mongo.explain'] = () => Promise.reject(new Error('unknown operator: $foo'));
    render(tab(payloadOf(FIND)));
    expect((await screen.findByTestId('mongo-explain-error')).textContent).toContain('$foo');
    answers['mongo.explain'] = plan;
    fireEvent.click(button('mongo-explain-retry'));
    await screen.findByTestId('mongo-explain-plan');
  });

  it('keeps the plan when measuring fails', async () => {
    await openPlan();
    answers['mongo.explain'] = () => Promise.reject(new Error('over the time limit'));
    fireEvent.click(button('mongo-explain-measure'));
    expect((await screen.findByTestId('mongo-explain-error')).textContent).toContain('time limit');
    expect(stages()).toEqual(['COLLSCAN']);
  });
});

describe('an index for the query', () => {
  const suggestion = () => within(screen.getByTestId('mongo-explain-suggestion'));

  it('is suggested with a reason for each key, and opens the form filled in', async () => {
    await openPlan();
    const create = await screen.findByTestId('mongo-explain-create-index');
    expect(suggestion().getByText('{ status: 1, at: -1 }')).toBeTruthy();
    fireEvent.click(create);
    const keys = screen.getAllByTestId('mongo-explain-key');
    expect(keys.map(({ dataset }) => [dataset.field, dataset.kind])).toEqual([
      ['status', 'asc'],
      ['at', 'desc']
    ]);
    expect(keys[0].textContent).toContain('compared with one value');
    expect(keys[1].textContent).toContain('gives the order');

    expect(screen.getByLabelText<HTMLInputElement>('Field 1').value).toBe('status');
    expect(screen.getByLabelText<HTMLInputElement>('Field 2').value).toBe('at');
    expect(calls.some(({ op }) => op === 'mongo.createIndex')).toBe(false);

    answers['mongo.createIndex'] = () => ({ name: 'status_1_at_-1', existed: false });
    answers['mongo.explain'] = () => ({ replyEjson: REPLIES['standalone.ixscan.queryPlanner'] });
    fireEvent.click(button('mongo-index-create'));
    await waitFor(() => expect(stages()).toContain('IXSCAN'));
    expect(screen.getByTestId('mongo-explain-built').textContent).toContain('status_1_at_-1');
    expect(calls.find(({ op }) => op === 'mongo.createIndex')?.req).toMatchObject({
      keys: [
        { field: 'status', kind: 'asc' },
        { field: 'at', kind: 'desc' }
      ]
    });
    expect(measured()).toHaveLength(0);
  });

  it('takes the collation of the query along', async () => {
    await openPlan('db.orders.find({ name: "ann" }).collation({ locale: "en", strength: 2 })');
    fireEvent.click(await screen.findByTestId('mongo-explain-create-index'));
    const collation = screen.getByTestId<HTMLInputElement>('mongo-index-collation');
    expect(collation.value).toContain('strength: 2');
  });

  it('is not suggested when one is there, and says so', async () => {
    const keys = [
      { field: 'status', direction: '1' },
      { field: 'at', direction: '-1' },
      { field: 'total', direction: '1' }
    ];
    answers['mongo.listIndexes'] = () => ({ indexes: [{ ...ID_INDEX, name: 'mine', keys }] });
    await openPlan();
    await waitFor(() =>
      expect(screen.getByTestId('mongo-explain-suggestion').textContent).toContain('mine')
    );
    expect(screen.queryByTestId('mongo-explain-create-index')).toBeNull();
  });

  it('names what the index does nothing for', async () => {
    await openPlan('db.orders.find({ status: "open", name: /ann/ })');
    fireEvent.click(await screen.findByTestId('mongo-explain-create-index'));
    const leftOut = screen.getByTestId('mongo-explain-left-out');
    expect(leftOut.textContent).toContain('no fixed start');
  });

  it('is not suggested on a view, whose indexes are not read', async () => {
    answers['mongo.collectionInfo'] = () => ({ ...INFO, kind: 'view' });
    await openPlan();
    await waitFor(() => expect(suggestion().getByText(/A view has no indexes/)).toBeTruthy());
    expect(calls.some(({ op }) => op === 'mongo.listIndexes')).toBe(false);
  });

  it('cannot be created on a read-only connection', async () => {
    answers['mongo.listIndexes'] = () => ({ ...LIST, changeRefusal: 'Read-only.' });
    await openPlan();
    expect((await screen.findByTestId('mongo-explain-create-index')).matches(':disabled')).toBe(
      true
    );
    expect(suggestion().getByText('Read-only.')).toBeTruthy();
  });

  it('is not guessed when the indexes cannot be read', async () => {
    answers['mongo.listIndexes'] = () => Promise.reject(new Error('not authorized'));
    await openPlan();
    await waitFor(() => expect(suggestion().getByText(/not authorized/)).toBeTruthy());
    expect(screen.queryByTestId('mongo-explain-create-index')).toBeNull();
  });
});

describe('opening the tab', () => {
  it('opens one for each collection, and reuses it with a new question', () => {
    const query = queryOf(FIND);
    openExplainTab({ connectionId: 'c1', database: 'shop' }, query);
    const [, payload, options] = vi.mocked(openTab).mock.calls[0];
    expect(payload).toMatchObject({ database: 'shop', collection: 'orders', query });
    expect(options?.title).toBe('Explain: orders');

    const open = [
      { tabId: 'other', kind: 'mongo-explain' as const, payload: payloadOf('db.items.find()') },
      { tabId: 'mine', kind: 'mongo-explain' as const, payload: payloadOf(FIND) }
    ];
    vi.mocked(listTabs).mockReturnValueOnce(open as never);
    openExplainTab({ connectionId: 'c1', database: 'shop' }, query);
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(focusTab).toHaveBeenCalledWith('mine');
    const [tabId, , update] = vi.mocked(updateTabPayload).mock.calls[0];
    expect(tabId).toBe('mine');
    const { askId } = update(open[1].payload as never) as MongoExplainTabPayload;
    expect(askId).toBeGreaterThan((payload as MongoExplainTabPayload).askId);
  });
});
