// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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

const row = (name: string) => {
  const found = screen.getAllByTestId('mongo-index').find(({ dataset }) => dataset.index === name);
  if (!found) throw new Error(`No index ${name}`);
  return within(found);
};
const button = (name: string, action: 'hide' | 'drop') =>
  row(name).getByTestId<HTMLButtonElement>(`mongo-index-${action}`);

describe('the list', () => {
  it('shows keys, options, size and use', async () => {
    await openTab();
    const index = row('at_-1');
    expect(index.getByLabelText('descending')).toBeTruthy();
    expect(index.getByText('unique')).toBeTruthy();
    expect(index.getByText('expires after 3,600 s')).toBeTruthy();
    expect(index.getByText('{ status: "open" }')).toBeTruthy();
    expect(index.getByText('1,234 times')).toBeTruthy();
    expect(row('_id_').getAllByText('–')).toHaveLength(2);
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
  it('leaves the index on _id alone', async () => {
    await openTab();
    expect(button('_id_', 'hide').disabled).toBe(true);
    expect(button('_id_', 'drop').disabled).toBe(true);
    expect(button('at_-1', 'drop').disabled).toBe(false);
  });

  it('offers none on a read-only connection, and says so', async () => {
    answers['mongo.listIndexes'] = () => ({ ...LIST, changeRefusal: 'Read-only.' });
    await openTab();
    expect(screen.getByTestId('mongo-indexes-refusal').textContent).toBe('Read-only.');
    expect(screen.getByTestId<HTMLButtonElement>('mongo-indexes-new').disabled).toBe(true);
    expect(button('at_-1', 'hide').disabled).toBe(true);
  });

  it('hides an index and reads the list again', async () => {
    await openTab();
    const before = requestsOf('mongo.listIndexes').length;
    fireEvent.click(button('at_-1', 'hide'));
    await waitFor(() => expect(requestsOf('mongo.listIndexes')).toHaveLength(before + 1));
    expect(requestsOf('mongo.setIndexHidden')).toEqual([
      { ...target, index: 'at_-1', isHidden: true }
    ]);
  });

  it('drops an index only once it is confirmed', async () => {
    await openTab();
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    fireEvent.click(button('at_-1', 'drop'));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(requestsOf('mongo.dropIndex')).toEqual([]);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    fireEvent.click(button('at_-1', 'drop'));
    await waitFor(() =>
      expect(requestsOf('mongo.dropIndex')).toEqual([{ ...target, index: 'at_-1' }])
    );
  });

  it('shows why a change failed', async () => {
    answers['mongo.setIndexHidden'] = () => Promise.reject(new Error('needs collMod'));
    await openTab();
    fireEvent.click(button('at_-1', 'hide'));
    await waitFor(() =>
      expect(hostDialogs.alert).toHaveBeenCalledWith({
        title: 'Index Not Changed',
        message: 'needs collMod'
      })
    );
  });

  it('says that an index was already gone, and reads the list again after that and a failure', async () => {
    vi.mocked(hostDialogs.confirm).mockResolvedValue(true);
    answers['mongo.dropIndex'] = () => ({ wasGone: true });
    await openTab();
    const before = requestsOf('mongo.listIndexes').length;
    fireEvent.click(button('at_-1', 'drop'));
    expect((await screen.findByTestId('mongo-indexes-built')).textContent).toBe(
      'The index "at_-1" was already gone.'
    );
    await waitFor(() => expect(requestsOf('mongo.listIndexes')).toHaveLength(before + 1));
    answers['mongo.setIndexHidden'] = () => Promise.reject(new Error('There is no index "at_-1".'));
    await waitFor(() => expect(button('at_-1', 'hide').disabled).toBe(false));
    fireEvent.click(button('at_-1', 'hide'));
    await waitFor(() => expect(requestsOf('mongo.listIndexes')).toHaveLength(before + 2));
  });
});

describe('a new index', () => {
  async function openDialog() {
    await openTab();
    fireEvent.click(screen.getByTestId('mongo-indexes-new'));
    return screen.findByRole('dialog');
  }
  const type = (field: HTMLElement, value: string) =>
    fireEvent.change(field, { target: { value } });

  it('shows what is missing only once it is asked for, then builds it', async () => {
    answers['mongo.createIndex'] = () => ({ name: 'n_1', existed: false });
    const dialog = within(await openDialog());
    expect(dialog.queryByText('Every key needs a field')).toBeNull();
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    expect(dialog.getByText('Every key needs a field')).toBeTruthy();
    expect(requestsOf('mongo.createIndex')).toEqual([]);

    type(dialog.getByLabelText('Field 1'), 'n');
    expect(dialog.getByTestId<HTMLInputElement>('mongo-index-name').placeholder).toBe('n_1');
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requestsOf('mongo.createIndex')).toEqual([
      {
        ...target,
        keys: [{ field: 'n', kind: 'asc' }],
        isUnique: false,
        isSparse: false,
        isHidden: false
      }
    ]);
  });

  it('asks before it deletes every document whose date has passed', async () => {
    answers['mongo.createIndex'] = () => ({ name: 'at_1', existed: false });
    const dialog = within(await openDialog());
    type(dialog.getByLabelText('Field 1'), 'at');
    type(dialog.getByTestId('mongo-index-expireAfter'), '0');
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(requestsOf('mongo.createIndex')).toEqual([]);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    await waitFor(() => expect(requestsOf('mongo.createIndex')).toHaveLength(1));
  });

  it('stays open with the reason when the server refuses', async () => {
    answers['mongo.createIndex'] = () => Promise.reject(new Error('duplicate key'));
    const dialog = within(await openDialog());
    type(dialog.getByLabelText('Field 1'), 'n');
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    expect((await dialog.findByTestId('mongo-index-error')).textContent).toBe('duplicate key');
  });

  it('stops the build before it closes', async () => {
    let reject: (error: Error) => void = () => undefined;
    answers['mongo.createIndex'] = () => new Promise((_resolve, no) => (reject = no));
    const dialog = within(await openDialog());
    type(dialog.getByLabelText('Field 1'), 'n');
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    fireEvent.click(await dialog.findByText('Stop'));
    const call = vi.mocked(callMongo).mock.calls.find(([, op]) => op === 'mongo.createIndex');
    expect(call?.[3]?.signal?.aborted).toBe(true);
    reject(new Error('Stopped'));
    fireEvent.click(await dialog.findByText('Cancel'));
    expect(dialog.queryByTestId('mongo-index-error')).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows an index that was built before the stop reached the server', async () => {
    let resolve: (result: object) => void = () => undefined;
    answers['mongo.createIndex'] = () => new Promise(yes => (resolve = yes));
    const dialog = within(await openDialog());
    type(dialog.getByLabelText('Field 1'), 'n');
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    fireEvent.click(await dialog.findByText('Stop'));
    const listed = requestsOf('mongo.listIndexes').length;
    resolve({ name: 'n_1', existed: false });
    await waitFor(() => expect(requestsOf('mongo.listIndexes').length).toBeGreaterThan(listed));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so when the index was there already', async () => {
    answers['mongo.createIndex'] = () => ({ name: 'at_-1', existed: true });
    const dialog = within(await openDialog());
    type(dialog.getByLabelText('Field 1'), 'at');
    fireEvent.click(dialog.getByTestId('mongo-index-create'));
    expect((await screen.findByTestId('mongo-indexes-built')).textContent).toContain('at_-1');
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
    await openTab();
    const [ready, failed] = (await screen.findAllByTestId('mongo-search-index')).map(
      ({ textContent }) => textContent
    );
    expect(ready).toContain('ready');
    expect(ready).toContain('1,200');
    expect(ready).toContain('{ mappings: { dynamic: true } }');
    expect(failed).toContain('Vector Search');
    expect(failed).toContain('failedToo many.');
  });

  it('are read again until the build ends, and then no more', async () => {
    let status = 'BUILDING';
    answers['mongo.listSearchIndexes'] = () => listed([searchIndex({ status })]);
    await openTab();
    await screen.findByText('building');
    expect(screen.getByText(/still use the version before/)).toBeTruthy();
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
    await openTab();
    fireEvent.click(await screen.findByTestId('mongo-search-index-new'));
    const before = listing();
    fireEvent.click(screen.getByText('Vector Search'));
    fireEvent.click(screen.getByTestId('mongo-search-index-create'));
    await waitFor(() => expect(listing()).toBe(before + 1));
    expect(requestsOf('mongo.createSearchIndex')).toEqual([
      expect.objectContaining({ ...target, index: 'vector_index', kind: 'vectorSearch' })
    ]);
    expect(screen.queryByTestId('mongo-search-index-create')).toBeNull();
  });

  it('keep the dialog open when the server refuses one, and close it when nobody knows', async () => {
    answers['mongo.listSearchIndexes'] = () => listed([]);
    answers['mongo.createSearchIndex'] = () => ({ kind: 'failed', message: 'No such analyzer' });
    await openTab();
    fireEvent.click(await screen.findByTestId('mongo-search-index-new'));
    fireEvent.click(screen.getByTestId('mongo-search-index-create'));
    const error = await screen.findByTestId('mongo-search-index-error');
    expect(error.textContent).toBe('No such analyzer');

    answers['mongo.createSearchIndex'] = () => ({ kind: 'unknown', message: 'Perhaps created.' });
    fireEvent.click(screen.getByTestId('mongo-search-index-create'));
    const notice = await screen.findByTestId('mongo-search-index-unknown');
    expect(notice.textContent).toBe('Perhaps created.');
    expect(screen.queryByTestId('mongo-search-index-create')).toBeNull();
  });

  it('are changed from the definition that is shown, and only when it differs', async () => {
    const index = searchIndex();
    answers['mongo.listSearchIndexes'] = () => listed([index]);
    answers['mongo.updateSearchIndex'] = () => ({ kind: 'done' });
    await openTab();
    fireEvent.click(await screen.findByTestId('mongo-search-index-edit'));
    const save = screen.getByTestId<HTMLButtonElement>('mongo-search-index-save');
    expect(screen.queryByTestId('mongo-search-index-name')).toBeNull();
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('mongo-search-index-definition'), {
      target: { value: '{ mappings: { dynamic: false } }' }
    });
    const before = listing();
    fireEvent.click(save);
    await waitFor(() => expect(listing()).toBe(before + 1));
    expect(requestsOf('mongo.updateSearchIndex')).toEqual([
      {
        ...target,
        index: 'default',
        definitionEjson: '{"mappings":{"dynamic":false}}',
        previousEjson: index.definitionEjson
      }
    ]);
    expect(screen.queryByTestId('mongo-search-index-save')).toBeNull();
  });

  it('are dropped only once that was confirmed', async () => {
    answers['mongo.listSearchIndexes'] = () => listed([searchIndex()]);
    answers['mongo.dropSearchIndex'] = () => ({ kind: 'done' });
    await openTab();
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(false);
    fireEvent.click(await screen.findByTestId('mongo-search-index-drop'));
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(requestsOf('mongo.dropSearchIndex')).toEqual([]);
    vi.mocked(hostDialogs.confirm).mockResolvedValueOnce(true);
    fireEvent.click(screen.getByTestId('mongo-search-index-drop'));
    await waitFor(() =>
      expect(requestsOf('mongo.dropSearchIndex')).toEqual([{ ...target, index: 'default' }])
    );
  });

  it('cannot be changed on a read-only connection', async () => {
    answers['mongo.listSearchIndexes'] = () =>
      listed([searchIndex()], { changeRefusal: 'Read-only.' });
    await openTab();
    const buttons = [
      await screen.findByTestId<HTMLButtonElement>('mongo-search-index-new'),
      screen.getByTestId<HTMLButtonElement>('mongo-search-index-edit'),
      screen.getByTestId<HTMLButtonElement>('mongo-search-index-drop')
    ];
    expect(buttons.map(({ disabled }) => disabled)).toEqual([true, true, true]);
  });
});
