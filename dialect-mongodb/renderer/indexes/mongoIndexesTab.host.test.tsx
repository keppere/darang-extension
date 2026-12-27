// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { alert: vi.fn(() => Promise.resolve()), confirm: vi.fn() }
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { hostDialogs } from '@host/renderer/dialogs';
import type { MongoIndex, MongoListIndexesResult } from '@ext/dialect-mongodb/shared/indexOps';
import type { MongoSearchIndex } from '@ext/dialect-mongodb/shared/searchIndexOps';
import { callMongo } from '../mongo.api';
import { changeIndexes, forgetIndexChanges, indexChanges } from './indexChanges.store';
import { MongoIndexesTab } from './MongoIndexesTab';

const target = { database: 'shop', collection: 'orders' };
const payload = { connectionId: 'c1', ...target };

const indexOf = (name: string, more: Partial<MongoIndex> = {}): MongoIndex => ({
  name,
  keys: [{ field: name.split('_')[0], direction: '1' }],
  isUnique: false,
  isSparse: false,
  isHidden: false,
  isBuilding: false,
  ...more
});

const LIST: MongoListIndexesResult = {
  indexes: [
    indexOf('_id_', { keys: [{ field: '_id', direction: '1' }], protection: 'Needed.' }),
    indexOf('at_-1', {
      keys: [{ field: 'at', direction: '-1' }],
      isUnique: true,
      expireAfterSeconds: 3600,
      partialFilterEjson: '{"status":"open"}',
      sizeBytes: 20480,
      use: { operations: 1234, sinceMs: 0 }
    })
  ]
};

type Op = Parameters<typeof callMongo>[1];
let answers: Partial<Record<Op, () => unknown>>;
const requestsOf = (op: Op) =>
  vi.mocked(callMongo).mock.calls.flatMap(([, called, req]) => (called === op ? [req] : []));

beforeEach(() => {
  vi.clearAllMocks();
  forgetIndexChanges('t');
  connection.status = 'connected';
  answers = {
    'mongo.listIndexes': () => LIST,
    'mongo.listSearchIndexes': () => ({ kind: 'absent' })
  };
  vi.mocked(callMongo).mockImplementation(
    async (_connectionId, op) => (await answers[op]?.()) as never
  );
});
afterEach(cleanup);

async function openTab() {
  const view = render(
    <StrictMode>
      <MongoIndexesTab tabId="t" isActive payload={payload} />
    </StrictMode>
  );
  await screen.findByTestId('mongo-indexes');
  return view;
}

const table = () => within(screen.getByTestId('mongo-indexes'));
const drawer = () => within(screen.getByTestId('mongo-drawer'));
const button = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId);
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const kinds = () => indexChanges('t').list.map(({ kind }) => kind);

const openDetails = (cell: string) => fireEvent.doubleClick(screen.getByText(cell));
async function pickFromMenu(cell: string, item: string) {
  fireEvent.contextMenu(screen.getByText(cell));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}
async function save() {
  click('mongo-indexes-save');
  await waitFor(() => expect(indexChanges('t').isSaving).toBe(false));
}

describe('the list', () => {
  it('shows keys, options, size and use in columns, and the rest in the details', async () => {
    await openTab();
    for (const text of ['{ at: -1 }', '1,234 times', '3,600 s', '{ status: "open" }', 'yes']) {
      expect(table().getByText(text)).toBeTruthy();
    }
    openDetails('at_-1');
    expect(drawer().getByText('descending')).toBeTruthy();
    expect(drawer().getByText(/^unique/)).toBeTruthy();
    expect(screen.getByTestId('mongo-screen-footer-text').textContent).toContain('2 indexes');
  });

  it('leaves the rows the filter names', async () => {
    await openTab();
    type(screen.getByTestId('mongo-indexes-filter'), 'open');
    expect(table().queryByText('_id_')).toBeNull();
    expect(table().getByText('at_-1')).toBeTruthy();
  });

  it('says why there is no use and no size', async () => {
    answers['mongo.listIndexes'] = () => ({
      ...LIST,
      sizeUnavailable: 'No size here.',
      useUnavailable: 'Needs the clusterMonitor role.'
    });
    await openTab();
    expect(screen.getByTestId('mongo-indexes-no-size').textContent).toBe('No size here.');
    expect(screen.getByTestId('mongo-indexes-no-use').textContent).toContain('clusterMonitor');
  });

  it('shows an error with a retry', async () => {
    answers['mongo.listIndexes'] = () => Promise.reject(new Error('not authorized'));
    render(<MongoIndexesTab tabId="t" isActive payload={payload} />);
    const error = await screen.findByTestId('mongo-indexes-error');
    expect(error.textContent).toContain('not authorized');
    answers['mongo.listIndexes'] = () => LIST;
    fireEvent.click(screen.getByText('Retry'));
    await screen.findByTestId('mongo-indexes');
  });
});

describe('changes', () => {
  it('leaves the index on _id alone, and says why', async () => {
    await openTab();
    openDetails('_id_');
    expect(button('mongo-index-hide').disabled).toBe(true);
    expect(button('mongo-index-drop').disabled).toBe(true);
    expect(drawer().getByText('Needed.')).toBeTruthy();
  });

  it('offers none on a read-only connection, and says so', async () => {
    answers['mongo.listIndexes'] = () => ({ ...LIST, changeRefusal: 'Read-only.' });
    await openTab();
    expect(screen.getByTestId('mongo-indexes-refusal').textContent).toBe('Read-only.');
    expect(button('mongo-indexes-new').disabled).toBe(true);
    openDetails('at_-1');
    expect(button('mongo-index-hide').disabled).toBe(true);
  });

  it('wait for a save, which hides the index and reads the list again', async () => {
    await openTab();
    expect(screen.queryByTestId('mongo-indexes-bar')).toBeNull();
    await pickFromMenu('at_-1', 'Hide Index');
    expect(requestsOf('mongo.setIndexHidden')).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('1 index not saved: 1 edited');
    const before = requestsOf('mongo.listIndexes').length;
    await save();
    await waitFor(() => expect(requestsOf('mongo.listIndexes')).toHaveLength(before + 1));
    expect(requestsOf('mongo.setIndexHidden')).toEqual([
      { ...target, index: 'at_-1', isHidden: true }
    ]);
    expect(screen.queryByTestId('mongo-indexes-bar')).toBeNull();
  });

  it('show their commands before they are saved, and can be taken back there', async () => {
    await openTab();
    await pickFromMenu('at_-1', 'Drop Index');
    click('mongo-indexes-review');
    fireEvent.click(screen.getByRole('radio', { name: 'Commands' }));
    expect(screen.getByTestId('mongo-indexes-review-commands').textContent).toBe(
      'db.getCollection("orders").dropIndex("at_-1");'
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Changes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(kinds()).toEqual([]);
  });

  it('drop an index only once that is confirmed', async () => {
    await openTab();
    await pickFromMenu('at_-1', 'Drop Index');
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    await save();
    expect(hostDialogs.confirm).toHaveBeenCalledTimes(1);
    expect(requestsOf('mongo.dropIndex')).toEqual([]);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    answers['mongo.dropIndex'] = () => ({ wasGone: true });
    await save();
    expect(requestsOf('mongo.dropIndex')).toEqual([{ ...target, index: 'at_-1' }]);
    expect(screen.getByTestId('mongo-indexes-note').textContent).toBe(
      'The index "at_-1" was already gone.'
    );
  });

  it('stay with their reason when they fail, and the list is read again', async () => {
    answers['mongo.setIndexHidden'] = () => Promise.reject(new Error('needs collMod'));
    await openTab();
    await pickFromMenu('at_-1', 'Hide Index');
    const before = requestsOf('mongo.listIndexes').length;
    await save();
    expect(screen.getByTestId('mongo-indexes-save-error').textContent).toBe('needs collMod');
    expect(kinds()).toEqual(['setHidden']);
    await waitFor(() => expect(requestsOf('mongo.listIndexes')).toHaveLength(before + 1));
  });
});

describe('a new index', () => {
  async function addIndex() {
    await openTab();
    click('mongo-indexes-new');
    return drawer();
  }

  it('says what is missing only once it is saved, then is built', async () => {
    answers['mongo.createIndex'] = () => ({ name: 'n_1', existed: false });
    const form = await addIndex();
    expect(form.queryByText('Every key needs a field')).toBeNull();
    await save();
    expect(form.getByText('Every key needs a field')).toBeTruthy();
    expect(requestsOf('mongo.createIndex')).toEqual([]);

    type(form.getByLabelText('Field 1'), 'n');
    expect(form.getByTestId<HTMLInputElement>('mongo-index-name').placeholder).toBe('n_1');
    expect(table().getByText('{ n: 1 }')).toBeTruthy();
    await save();
    expect(requestsOf('mongo.createIndex')).toEqual([
      {
        ...target,
        keys: [{ field: 'n', kind: 'asc' }],
        isUnique: false,
        isSparse: false,
        isHidden: false
      }
    ]);
    expect(screen.queryByTestId('mongo-new-index')).toBeNull();
  });

  it('can be written in its row', async () => {
    await addIndex();
    changeIndexes('t', {
      type: 'setKeys',
      id: indexChanges('t').list[0].id,
      keys: [{ field: 'n', kind: 'asc' }]
    });
    fireEvent.doubleClick(await table().findByText('{ n: 1 }'));
    const cell = () => table().getByRole('textbox', { name: 'Keys' });
    type(cell(), '{ n: 3 }');
    fireEvent.keyDown(cell(), { key: 'Enter' });
    expect(await table().findByText(/"n" is none of/)).toBeTruthy();
    type(cell(), '{ n: -1, m: "text" }');
    fireEvent.keyDown(cell(), { key: 'Enter' });
    expect(await table().findByText('n_-1_m_text')).toBeTruthy();
  });

  it('asks before it deletes every document whose date has passed', async () => {
    answers['mongo.createIndex'] = () => ({ name: 'at_1', existed: false });
    const form = await addIndex();
    type(form.getByLabelText('Field 1'), 'at');
    type(form.getByTestId('mongo-index-expireAfter'), '0');
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    await save();
    expect(hostDialogs.confirm).toHaveBeenCalledTimes(1);
    expect(requestsOf('mongo.createIndex')).toEqual([]);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    await save();
    expect(requestsOf('mongo.createIndex')).toHaveLength(1);
  });

  it('keeps its form with the reason when the server refuses', async () => {
    answers['mongo.createIndex'] = () => Promise.reject(new Error('duplicate key'));
    const form = await addIndex();
    type(form.getByLabelText('Field 1'), 'n');
    await save();
    expect(form.getByTestId('mongo-index-error').textContent).toBe('duplicate key');
  });

  it('can be stopped while it is built', async () => {
    let reject: (error: Error) => void = () => undefined;
    answers['mongo.createIndex'] = () => new Promise((_resolve, no) => (reject = no));
    const form = await addIndex();
    type(form.getByLabelText('Field 1'), 'n');
    click('mongo-indexes-save');
    fireEvent.click(await screen.findByTestId('mongo-indexes-stop'));
    const call = vi.mocked(callMongo).mock.calls.find(([, op]) => op === 'mongo.createIndex');
    expect(call?.[3]?.signal?.aborted).toBe(true);
    reject(new Error('The build was stopped.'));
    expect((await screen.findByTestId('mongo-indexes-save-error')).textContent).toBe(
      'The build was stopped.'
    );
    expect(kinds()).toEqual(['create']);
  });

  it('is not kept as unsaved when it was built before the stop reached the server', async () => {
    let resolve: (result: object) => void = () => undefined;
    answers['mongo.createIndex'] = () => new Promise(yes => (resolve = yes));
    const form = await addIndex();
    type(form.getByLabelText('Field 1'), 'n');
    click('mongo-indexes-save');
    fireEvent.click(await screen.findByTestId('mongo-indexes-stop'));
    resolve({ name: 'n_1', existed: false });
    await waitFor(() => expect(kinds()).toEqual([]));
  });

  it('says so when the index was there already', async () => {
    answers['mongo.createIndex'] = () => ({ name: 'at_-1', existed: true });
    const form = await addIndex();
    type(form.getByLabelText('Field 1'), 'at');
    await save();
    expect(screen.getByTestId('mongo-indexes-note').textContent).toContain('at_-1');
  });

  it('starts as a copy of another', async () => {
    await openTab();
    await pickFromMenu('at_-1', 'Duplicate Index');
    expect(drawer().getByTestId<HTMLInputElement>('mongo-index-expireAfter').value).toBe('3600');
  });
});

describe('search indexes', () => {
  const searchIndex = (more: Partial<MongoSearchIndex> = {}): MongoSearchIndex => ({
    name: 'default',
    kind: 'search',
    status: 'READY',
    isQueryable: true,
    definitionEjson: '{"mappings":{"dynamic":true}}',
    documentCount: 1200,
    ...more
  });
  const listed = (indexes: MongoSearchIndex[], more = {}) => ({ kind: 'listed', indexes, ...more });
  const listing = () => requestsOf('mongo.listSearchIndexes').length;

  it('do not show on a server without Search', async () => {
    await openTab();
    await waitFor(() => expect(listing()).toBeGreaterThan(0));
    expect(screen.queryByTestId('mongo-search-indexes')).toBeNull();
    expect(screen.queryByText(/search/i)).toBeNull();
  });

  async function openSearch() {
    await openTab();
    fireEvent.click(await screen.findByRole('radio', { name: 'Search Indexes' }));
  }

  it('show their status, and why a build failed', async () => {
    answers['mongo.listSearchIndexes'] = () =>
      listed([
        searchIndex(),
        searchIndex({
          name: 'v',
          kind: 'vectorSearch',
          status: 'FAILED',
          isQueryable: false,
          documentCount: undefined,
          message: 'Too many.'
        })
      ]);
    await openSearch();
    for (const text of ['ready', '1,200', 'Vector Search', 'failed']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.getAllByText('{ mappings: { dynamic: true } }')).toHaveLength(2);
    openDetails('failed');
    expect(drawer().getByText('Too many.')).toBeTruthy();
  });

  it('are read again until the build ends, and then no more', async () => {
    let status = 'BUILDING';
    answers['mongo.listSearchIndexes'] = () => listed([searchIndex({ status })]);
    await openSearch();
    await screen.findByText('building');
    openDetails('building');
    expect(drawer().getByText(/still use the version before/)).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    const before = listing();
    status = 'READY';
    await screen.findByText('ready', undefined, { timeout: 5_000 });
    expect(listing()).toBe(before + 1);
    await new Promise(resolve => setTimeout(resolve, 2_500));
    expect(listing()).toBe(before + 1);
  }, 15_000);

  it('are created, and the list is read again', async () => {
    answers['mongo.listSearchIndexes'] = () => listed([]);
    answers['mongo.createSearchIndex'] = () => ({ kind: 'done' });
    await openSearch();
    click('mongo-search-index-new');
    const before = listing();
    fireEvent.click(drawer().getByRole('radio', { name: 'Vector Search' }));
    await save();
    await waitFor(() => expect(listing()).toBe(before + 1));
    expect(requestsOf('mongo.createSearchIndex')).toEqual([
      expect.objectContaining({ ...target, index: 'vector_index', kind: 'vectorSearch' })
    ]);
  });

  it('stay unsaved when the server refuses one, and not when nobody knows', async () => {
    answers['mongo.listSearchIndexes'] = () => listed([]);
    answers['mongo.createSearchIndex'] = () => ({ kind: 'failed', message: 'No such analyzer' });
    await openSearch();
    click('mongo-search-index-new');
    await save();
    expect(drawer().getByTestId('mongo-index-error').textContent).toBe('No such analyzer');

    answers['mongo.createSearchIndex'] = () => ({ kind: 'unknown', message: 'Perhaps created.' });
    await save();
    expect(screen.getByTestId('mongo-indexes-note').textContent).toBe('Perhaps created.');
    expect(kinds()).toEqual([]);
  });

  it('are changed from the definition that was there when the change began', async () => {
    const index = searchIndex();
    answers['mongo.listSearchIndexes'] = () => listed([index]);
    answers['mongo.updateSearchIndex'] = () => ({ kind: 'done' });
    await openSearch();
    openDetails('ready');
    type(screen.getByTestId('mongo-search-index-definition'), '{ mappings: { dynamic: false } }');
    await save();
    expect(requestsOf('mongo.updateSearchIndex')).toEqual([
      {
        ...target,
        index: 'default',
        definitionEjson: '{"mappings":{"dynamic":false}}',
        previousEjson: index.definitionEjson
      }
    ]);
  });

  it('are dropped only once that was confirmed', async () => {
    answers['mongo.listSearchIndexes'] = () => listed([searchIndex()]);
    answers['mongo.dropSearchIndex'] = () => ({ kind: 'gone' });
    await openSearch();
    await pickFromMenu('ready', 'Drop Search Index');
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    await save();
    expect(requestsOf('mongo.dropSearchIndex')).toEqual([]);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    await save();
    expect(requestsOf('mongo.dropSearchIndex')).toEqual([{ ...target, index: 'default' }]);
    expect(screen.getByTestId('mongo-indexes-note').textContent).toBe(
      'The index "default" was already gone.'
    );
  });

  it('cannot be changed on a read-only connection', async () => {
    answers['mongo.listSearchIndexes'] = () =>
      listed([searchIndex()], { changeRefusal: 'Read-only.' });
    await openSearch();
    expect(button('mongo-search-index-new').disabled).toBe(true);
    openDetails('ready');
    expect(button('mongo-search-index-drop').disabled).toBe(true);
    expect(screen.getByTestId<HTMLTextAreaElement>('mongo-search-index-definition').readOnly).toBe(
      true
    );
  });
});
