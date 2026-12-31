// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.hoisted(() => {
  // The grid's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

vi.mock('@host/renderer/tabs', () => ({
  focusTab: vi.fn(),
  listTabs: vi.fn(() => []),
  openTab: vi.fn(() => 'new-tab'),
  updateTabPayload: vi.fn()
}));
const connection = vi.hoisted(() => ({ status: 'connected' }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(() => Promise.resolve({ status: 'connected' }))
}));
vi.mock('@host/renderer/uiState', () => ({
  writeHostClipboardText: vi.fn(() => Promise.resolve({ success: true }))
}));
vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { confirm: vi.fn(), prompt: vi.fn(), alert: vi.fn() }
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { connectHostConnection } from '@host/renderer/query';
import { hostDialogs } from '@host/renderer/dialogs';
import { focusTab, listTabs, openTab } from '@host/renderer/tabs';
import { writeHostClipboardText } from '@host/renderer/uiState';
import type { MongoCollectionInfo, MongoFindPageResult } from '@ext/dialect-mongodb/shared/ops';
import { callMongo } from '../mongo.api';
import { mongoUi } from '../ui';
import { forgetSettings } from './documentsMemory';
import { MongoDocumentsTab } from './MongoDocumentsTab';

const target = { connectionId: 'c1', database: 'shop', table: 'orders' };
const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };

// ── A server ──

type Op = Parameters<typeof callMongo>[1];
interface Call {
  op: Op;
  req: Record<string, unknown>;
  signal?: AbortSignal;
}

let calls: Call[];
let answers: Partial<Record<Op, (req: Record<string, unknown>) => unknown>>;

const INFO: MongoCollectionInfo = {
  kind: 'collection',
  isCapped: false,
  hasTransactions: false,
  optionsEjson: '{}'
};

function pageOf(...documentEjsons: string[]): MongoFindPageResult {
  return {
    documents: documentEjsons.map(documentEjson => ({
      kind: 'document',
      documentEjson,
      byteLength: documentEjson.length
    })),
    sortsInMemory: false
  };
}

const ORDER = '{"_id":{"$numberInt":"1"},"status":"open","lines":[{"sku":"a"}]}';
const callsOf = (op: Op) => calls.filter(call => call.op === op);
const pending = () => new Promise<never>(() => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  forgetSettings('t');
  connection.status = 'connected';
  calls = [];
  answers = {
    'mongo.findPage': () => pageOf(ORDER),
    'mongo.collectionInfo': () => INFO,
    'mongo.analyseSchema': pending,
    'mongo.count': () => ({ count: 2_400_000, isEstimate: true })
  };
  vi.mocked(callMongo).mockImplementation(async (_connectionId, op, req, { signal } = {}) => {
    calls.push({ op, req: { ...req }, signal });
    return (await answers[op]?.({ ...req })) as never;
  });
  // happy-dom lays nothing out, and a virtual list draws only what fits.
  for (const side of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const) {
    vi.spyOn(HTMLElement.prototype, side, 'get').mockReturnValue(800);
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const tab = () => (
  <StrictMode>
    <MongoDocumentsTab tabId="t" isActive payload={payload} />
  </StrictMode>
);

async function openTabWithDocuments() {
  const view = render(tab());
  await screen.findByTestId('mongo-documents-table');
  return view;
}

async function showView(name: string): Promise<void> {
  fireEvent.click(screen.getByTestId('mongo-documents-view'));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}

const footer = () => screen.getByTestId('mongo-documents-tab').textContent;
const filterField = () => screen.getByTestId<HTMLTextAreaElement>('mongo-query-filter');

function find(text: string): void {
  fireEvent.change(filterField(), { target: { value: text } });
  fireEvent.keyDown(filterField(), { key: 'Enter' });
}

// ── Tests ──

describe('a query that needs a word first', () => {
  it('asks before the server runs JavaScript', async () => {
    await openTabWithDocuments();
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const asked = callsOf('mongo.findPage').length;
    find("{ $where: 'this.a > 1' }");
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(vi.mocked(hostDialogs.confirm).mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining('$where')
    });
    expect(callsOf('mongo.findPage')).toHaveLength(asked);
    find("{ $where: 'this.a > 1' }");
    await waitFor(() => expect(callsOf('mongo.findPage').length).toBeGreaterThan(asked));
  });

  it('does not ask on a connection that turned the questions off', async () => {
    answers['mongo.collectionInfo'] = () => ({ ...INFO, runsUnasked: true });
    await openTabWithDocuments();
    const asked = callsOf('mongo.findPage').length;
    find("{ $where: 'this.a > 1' }");
    await waitFor(() => expect(callsOf('mongo.findPage').length).toBeGreaterThan(asked));
    expect(hostDialogs.confirm).not.toHaveBeenCalled();
  });

  it('does not ask for an ordinary one', async () => {
    await openTabWithDocuments();
    const asked = callsOf('mongo.findPage').length;
    find("{ status: 'open' }");
    await waitFor(() => expect(callsOf('mongo.findPage').length).toBeGreaterThan(asked));
    expect(hostDialogs.confirm).not.toHaveBeenCalled();
  });

  it('says when fewer were read because the documents are large', async () => {
    answers['mongo.findPage'] = () => ({ ...pageOf(ORDER), next: { kind: 'skip', skip: 1 } });
    await openTabWithDocuments();
    expect(screen.getByTestId('mongo-documents-cut').textContent).toContain('1 were read at first');
  });
});

describe('opening a collection', () => {
  it('opens a Documents tab named after it', async () => {
    expect(await mongoUi.openTable?.(target)).toBe('new-tab');
    expect(openTab).toHaveBeenCalledWith('mongo-documents', payload, {
      title: 'orders',
      connectionId: 'c1',
      database: 'shop'
    });
  });

  it('focuses the tab already on it, not one on the same name in another database', async () => {
    vi.mocked(listTabs).mockReturnValueOnce([
      { tabId: 'other', payload: { ...payload, database: 'archive' } },
      { tabId: 'open', payload }
    ] as ReturnType<typeof listTabs>);
    expect(await mongoUi.openTable?.(target)).toBe('open');
    expect(focusTab).toHaveBeenCalledWith('open');
    expect(openTab).not.toHaveBeenCalled();
  });
});

describe('loading', () => {
  it('shows the first documents as a table, and aborts what the first of two mounts asked', async () => {
    await openTabWithDocuments();
    expect(screen.getByText('open')).toBeTruthy();
    expect(screen.getByText('{ sku: "a" }', { exact: false })).toBeTruthy();
    expect(footer()).toContain('1 document');
    const finds = callsOf('mongo.findPage');
    expect(finds.map(call => call.signal?.aborted)).toEqual([true, true].slice(0, finds.length));
    expect(finds).toHaveLength(2);
    expect(finds[1].req).toMatchObject({ database: 'shop', collection: 'orders', limit: 50 });
  });

  it('aborts a running request when a new one starts and ignores its late answer', async () => {
    let answerFirst: (page: MongoFindPageResult) => void = () => undefined;
    await openTabWithDocuments();
    answers['mongo.findPage'] = () => new Promise(resolve => (answerFirst = resolve));
    find('{ status: "late" }');
    await waitFor(() => expect(callsOf('mongo.findPage')).toHaveLength(3));
    answers['mongo.findPage'] = () => pageOf('{"_id":"second"}');
    find('{ status: "new" }');
    await screen.findByText('second');
    expect(callsOf('mongo.findPage')[2].signal?.aborted).toBe(true);
    await act(async () => answerFirst(pageOf('{"_id":"first"}')));
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.getByText('second')).toBeTruthy();
  });

  it('stops on request and runs again', async () => {
    answers['mongo.findPage'] = pending;
    render(tab());
    fireEvent.click(await screen.findByTestId('mongo-query-stop'));
    await screen.findByTestId('mongo-documents-stopped');
    expect(callsOf('mongo.findPage').every(call => call.signal?.aborted)).toBe(true);
    answers['mongo.findPage'] = () => pageOf(ORDER);
    fireEvent.click(screen.getByTestId('mongo-documents-retry'));
    await screen.findByTestId('mongo-documents-table');
  });

  it('shows an error with a retry', async () => {
    answers['mongo.findPage'] = () => Promise.reject(new Error('unknown operator: $foo'));
    render(tab());
    const error = await screen.findByTestId('mongo-documents-error');
    expect(error.textContent).toContain('unknown operator: $foo');
    answers['mongo.findPage'] = () => pageOf(ORDER);
    fireEvent.click(screen.getByTestId('mongo-documents-retry'));
    await screen.findByTestId('mongo-documents-table');
  });

  it('comes back with its query and view after the app unmounted it', async () => {
    const { unmount } = await openTabWithDocuments();
    find('{ status: "open" }');
    await showView('Tree');
    await screen.findByTestId('mongo-documents-tree');
    unmount();
    calls = [];
    render(tab());
    await screen.findByTestId('mongo-documents-tree');
    expect(filterField().value).toBe('{ status: "open" }');
    expect(callsOf('mongo.findPage')[0].req.filterEjson).toBe('{"status":"open"}');
  });
});

async function explain(): Promise<void> {
  fireEvent.click(screen.getByTestId('mongo-documents-more'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Explain This Query' }));
}

describe('the filter bar', () => {
  it('sends filter and options as EJSON on Enter, and Shift+Enter breaks the line', async () => {
    await openTabWithDocuments();
    fireEvent.click(screen.getByTestId('mongo-query-options'));
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: '{ total: -1 }' } });
    fireEvent.keyDown(filterField(), { key: 'Enter', shiftKey: true });
    expect(callsOf('mongo.findPage')).toHaveLength(2);
    find('{ total: { $gt: 5 } }');
    await waitFor(() => expect(callsOf('mongo.findPage')).toHaveLength(3));
    expect(callsOf('mongo.findPage')[2].req).toMatchObject({
      filterEjson: '{"total":{"$gt":{"$numberInt":"5"}}}',
      sortEjson: '{"total":{"$numberInt":"-1"}}'
    });
    expect(screen.getByTestId('mongo-query-options').textContent).toContain('(1)');
  });

  it('points at a mistake and sends nothing', async () => {
    await openTabWithDocuments();
    find('{ total: abc }');
    const problem = await screen.findByTestId('mongo-query-problem');
    expect(problem.textContent).toContain('Line 1, column 10');
    expect(problem.querySelector('code > span')?.textContent).toBe('abc');
    expect(filterField().getAttribute('aria-invalid')).toBe('true');
    expect(callsOf('mongo.findPage')).toHaveLength(2);
  });

  it('explains what is typed, without finding it first', async () => {
    await openTabWithDocuments();
    fireEvent.click(screen.getByTestId('mongo-query-options'));
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: '{ total: -1 }' } });
    fireEvent.change(filterField(), { target: { value: '{ total: 5 }' } });
    await explain();
    expect(vi.mocked(openTab).mock.calls.at(-1)).toMatchObject([
      'mongo-explain',
      {
        collection: 'orders',
        query: {
          kind: 'find',
          filterEjson: '{"total":{"$numberInt":"5"}}',
          optionsEjson: '{"sort":{"total":{"$numberInt":"-1"}}}'
        }
      },
      { title: 'Explain: orders' }
    ]);
    expect(callsOf('mongo.findPage')).toHaveLength(2);
  });

  it('explains nothing while there is a mistake, and points at it', async () => {
    await openTabWithDocuments();
    vi.mocked(openTab).mockClear();
    fireEvent.change(filterField(), { target: { value: '{ total: abc }' } });
    await explain();
    expect(screen.getByTestId('mongo-query-problem').textContent).toContain('column 10');
    expect(openTab).not.toHaveBeenCalled();
  });

  it('offers Reset when nothing matches', async () => {
    await openTabWithDocuments();
    answers['mongo.findPage'] = req => (req.filterEjson ? pageOf() : pageOf(ORDER));
    find('{ status: "none" }');
    const empty = await screen.findByTestId('mongo-documents-no-match');
    fireEvent.click(empty.querySelector('button')!);
    await screen.findByTestId('mongo-documents-table');
    expect(filterField().value).toBe('');
  });
});

describe('sorting', () => {
  it('sorts the loaded documents by themselves, and all of them on the server', async () => {
    answers['mongo.findPage'] = () =>
      pageOf('{"_id":"a","n":{"$numberInt":"2"}}', '{"_id":"b","n":{"$numberInt":"10"}}');
    await openTabWithDocuments();
    const ids = () => screen.getAllByText(/^[ab]$/).map(cell => cell.textContent);
    expect(ids()).toEqual(['a', 'b']);
    await sortBy('n', 'Sort Descending', 'Loaded Documents');
    expect(ids()).toEqual(['b', 'a']);
    expect(callsOf('mongo.findPage')).toHaveLength(2);
    await sortBy('n', 'Sort Ascending', 'All Documents, on the Server');
    await waitFor(() =>
      expect(callsOf('mongo.findPage').at(-1)?.req.sortEjson).toBe('{"n":{"$numberInt":"1"}}')
    );
  });
});

async function sortBy(column: string, direction: string, scope: string): Promise<void> {
  fireEvent.contextMenu(screen.getByText(column));
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(`${direction}`) }));
  fireEvent.click(await screen.findByRole('menuitem', { name: scope }));
}

/** The table loads more as it is scrolled, which nothing here can do; the other views have a button. */
async function loadMore(): Promise<void> {
  await showView('Tree');
  fireEvent.click(screen.getByTestId('mongo-documents-load-more'));
}

describe('where the table is scrolled to', () => {
  it('starts another query at its first document, and stays where it was after Refresh', async () => {
    await openTabWithDocuments();
    const viewport = screen
      .getByTestId('mongo-documents-table')
      .querySelector<HTMLElement>('.abc-grid-viewport');
    if (!viewport) throw new Error('The table has no viewport.');
    const readings = callsOf('mongo.findPage').length;

    // The table goes to the top once when it is mounted. On a busy computer that is still to come.
    await act(async () => undefined);
    viewport.scrollTop = 600;
    fireEvent.click(screen.getByTitle('Refresh'));
    await waitFor(() => expect(callsOf('mongo.findPage')).toHaveLength(readings + 1));
    await act(async () => undefined);
    expect(viewport.scrollTop).toBe(600);

    find('{ status: "open" }');
    await waitFor(() => expect(viewport.scrollTop).toBe(0));
  });
});

describe('loading more and counting', () => {
  it('adds the next documents to the list, with the estimate', async () => {
    const next = { kind: 'after', idEjson: '{"$numberInt":"1"}' } as const;
    answers['mongo.findPage'] = req =>
      req.start ? pageOf('{"_id":"last"}') : { ...pageOf(ORDER), next, sortsInMemory: true };
    await openTabWithDocuments();
    await waitFor(() => expect(footer()).toContain('1 of about 2,400,000 documents'));
    expect(screen.getByTestId('mongo-documents-memory-sort')).toBeTruthy();
    await loadMore();
    await waitFor(() =>
      expect(screen.getByTestId('mongo-documents-tree').textContent).toContain('"last"')
    );
    expect(callsOf('mongo.findPage').at(-1)?.req.start).toEqual(next);
    expect(footer()).toContain('2 documents');
    expect(screen.getByTestId('mongo-documents-tree').textContent).toContain('open');
    expect(callsOf('mongo.count')).toHaveLength(1);
  });

  it('starts from the first document again when the order changed, and says so', async () => {
    const next = { kind: 'skip', skip: 1, index: 'a_1' } as const;
    answers['mongo.findPage'] = req =>
      req.start
        ? { ...pageOf('{"_id":"new order"}'), isFirstPageAgain: true }
        : { ...pageOf(ORDER), next };
    await openTabWithDocuments();
    await loadMore();
    await waitFor(() =>
      expect(screen.getByTestId('mongo-documents-tree').textContent).toContain('"new order"')
    );
    expect(screen.getByTestId('mongo-documents-first-page-again')).toBeTruthy();
    expect(footer()).toContain('1 document');
    expect(screen.queryByTestId('mongo-documents-load-more')).toBeNull();
  });

  it('counts exactly on request, and can stop that', async () => {
    answers['mongo.findPage'] = () => ({ ...pageOf(ORDER), next: { kind: 'skip', skip: 1 } });
    await openTabWithDocuments();
    answers['mongo.count'] = pending;
    fireEvent.click(await screen.findByTestId('mongo-documents-count-exactly'));
    fireEvent.click(await screen.findByTestId('mongo-documents-stop-count'));
    const exact = callsOf('mongo.count').find(call => call.req.filterEjson === '{}');
    await waitFor(() => expect(exact?.signal?.aborted).toBe(true));
  });
});

describe('the JSON view', () => {
  it('folds, switches to EJSON and copies the whole document', async () => {
    await openTabWithDocuments();
    await showView('JSON (Shell)');
    const text = () => screen.getByTestId('mongo-documents-json').textContent;
    expect(text()).toContain('sku: "a"');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse lines' }));
    expect(text()).not.toContain('sku');
    expect(text()).toContain('1 item');
    await showView('JSON (EJSON)');
    expect(text()).toContain('"_id": {"$numberInt":"1"}');
    fireEvent.click(screen.getByTestId('mongo-document-copy'));
    await screen.findByText('Copied');
    const copied = vi.mocked(writeHostClipboardText).mock.calls[0][0];
    expect(JSON.parse(copied)).toEqual(JSON.parse(ORDER));
  });
});

describe('the Tree view', () => {
  it('shows types and opens a node with the keyboard', async () => {
    await openTabWithDocuments();
    await showView('Tree');
    const tree = screen.getByTestId('mongo-documents-tree');
    expect(tree.textContent).toContain('int32');
    expect(tree.textContent).not.toContain('sku');
    const press = (key: string) => fireEvent.keyDown(tree, { key });
    press('End');
    const selected = () => tree.querySelector('[aria-selected="true"]');
    expect(selected()?.textContent).toContain('lines');
    expect(tree.getAttribute('aria-activedescendant')).toBe(selected()?.id);
    press('ArrowRight');
    expect(selected()?.getAttribute('aria-expanded')).toBe('true');
    press('ArrowDown');
    press('Enter');
    expect(tree.textContent).toContain('sku');
  });
});

describe('a document too large for the page', () => {
  it('shows its size and loads on request', async () => {
    answers['mongo.findPage'] = () => ({
      documents: [{ kind: 'stub', keyEjson: '{"_id":"big"}', byteLength: 3 * 1024 * 1024 }],
      sortsInMemory: false
    });
    answers['mongo.readDocument'] = () => ({ documentEjson: '{"_id":"big","body":"whole"}' });
    await openTabWithDocuments();
    expect(screen.getByTestId('mongo-documents-all-large').textContent).toContain('Too large');
    fireEvent.click(await screen.findByTitle(/Load This Document \(3 MB/));
    await screen.findByText('whole');
    expect(screen.queryByTestId('mongo-documents-all-large')).toBeNull();
    expect(callsOf('mongo.readDocument')[0].req.keyEjson).toBe('{"_id":"big"}');
    expect(screen.queryByTitle(/Load This Document/)).toBeNull();
  });
});

describe('what kind of collection it is', () => {
  it('says an empty collection is empty', async () => {
    answers['mongo.findPage'] = () => pageOf();
    render(tab());
    const empty = await screen.findByTestId('mongo-documents-empty');
    await waitFor(() => expect(empty.textContent).toBe('This collection has no documents'));
  });

  it.each([
    [{}, 'This collection is no longer there'],
    [{ source: 'people' }, 'This view reads "people", which is no longer there']
  ])('says that the collection is gone: %j', async (missing, title) => {
    answers['mongo.findPage'] = () => ({ ...pageOf(), missing });
    render(tab());
    expect((await screen.findByTestId('mongo-documents-missing')).textContent).toBe(title);
  });

  it.each([
    ['view', 'view', 'A view is read-only.'],
    ['timeseries', 'time series collection', 'Documents of a time series collection cannot be …']
  ] as const)(
    'names a %s, says why it is read-only and does not count it',
    async (kind, name, editRefusal) => {
      answers['mongo.collectionInfo'] = () => ({ ...INFO, kind, editRefusal });
      await openTabWithDocuments();
      const refusal = await screen.findByTestId('mongo-documents-edit-refusal');
      expect(refusal.textContent).toBe(editRefusal);
      expect(screen.getByText(name)).toBeTruthy();
      expect(callsOf('mongo.count')).toHaveLength(0);
    }
  );
});

describe('without a connection', () => {
  it('asks nothing until it is connected', async () => {
    connection.status = 'disconnected';
    const { rerender } = render(tab());
    fireEvent.click(screen.getByTestId('mongo-documents-connect'));
    await waitFor(() => expect(connectHostConnection).toHaveBeenCalledWith('c1'));
    expect(calls).toHaveLength(0);
    connection.status = 'connected';
    rerender(tab());
    await screen.findByTestId('mongo-documents-table');
  });

  it('keeps the loaded page when the connection is lost', async () => {
    const { rerender } = await openTabWithDocuments();
    connection.status = 'disconnected';
    rerender(tab());
    expect(screen.getByTestId('mongo-documents-disconnected').textContent).toContain(
      'Disconnected'
    );
    expect(screen.getByText('open')).toBeTruthy();
    expect(screen.getByTestId<HTMLButtonElement>('mongo-query-run').disabled).toBe(true);
  });
});
