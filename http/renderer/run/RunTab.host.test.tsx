// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const { api, dialogs } = vi.hoisted(() => ({
  api: {
    listEnvironments: vi.fn(),
    pickRunData: vi.fn(),
    queryRunData: vi.fn(),
    forgetRunData: vi.fn(async () => {}),
    startRun: vi.fn(),
    readRun: vi.fn(),
    answerRun: vi.fn(async () => {}),
    cancelRun: vi.fn(async () => {}),
    discardRun: vi.fn(async () => {}),
    findRun: vi.fn(),
    readRunReply: vi.fn(),
    exportRun: vi.fn(),
    checkScripts: vi.fn(async (texts: string[]) => texts.map(() => false)),
    allowScripts: vi.fn(async () => {})
  },
  dialogs: { alert: vi.fn(), confirm: vi.fn() }
}));
vi.mock('../database/QueryFields', () => ({
  QueryFields: ({ query, onChange }: Parameters<typeof QueryFields>[0]) => (
    <textarea
      aria-label="Query"
      onChange={({ target }) => onChange({ ...query, connectionId: 'db', sql: target.value })}
    />
  )
}));
vi.mock('../http.api', () => ({ httpApi: api }));
vi.mock('@host/renderer/uiState', async importOriginal => ({
  ...(await importOriginal<object>()),
  hostDialogs: dialogs
}));
// happy-dom has no layout, so the virtual list would draw no rows.
vi.mock('@host/renderer/ui', async importOriginal => ({
  ...(await importOriginal<typeof HostUi>()),
  VirtualTree: ({ rows, renderRow, emptyState }: Parameters<typeof HostUi.VirtualTree>[0]) => (
    <div>
      {rows.length === 0
        ? emptyState
        : rows.map((row, i) => <div key={i}>{renderRow(row, i)}</div>)}
    </div>
  )
}));

import type * as HostUi from '@host/renderer/ui';
import type { QueryFields } from '../database/QueryFields';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import {
  addFolder,
  addRequest,
  chooseItemEnvironment,
  editRequest,
  editScript
} from '@ext/http/shared/collectionEdits';
import type { HttpRunPage } from '@ext/http/shared/run/run.types';
import {
  editCollection,
  showCollection,
  useCollectionsStore
} from '../collections/collections.store';
import { chooseEnvironment } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { useScriptReviews } from '../request/scripts/scriptReview.store';
import { dropRun, followRun } from './runs.store';
import { RunTab } from './RunTab';

const tab = { collectionId: 'c1', folderId: 'f' };

const page = (more: Partial<HttpRunPage> = {}): HttpRunPage => ({
  info: {
    ...tab,
    name: 'API',
    folderName: 'Users',
    environmentId: 'e1',
    requests: [
      { id: 'one', name: 'One', path: [], method: 'GET' },
      { id: 'two', name: 'Two', path: ['Deep'], method: 'POST' }
    ],
    iterations: 1,
    startedAt: 1000
  },
  state: 'running',
  totals: { planned: 2, passed: 0, failed: 0, checksPassed: 0, checksFailed: 0 },
  entries: [],
  hasMore: false,
  ...more
});

function setEnvironment(environment: 'production' | 'staging'): void {
  useEnvironmentsStore.setState({
    environments: [
      {
        id: 'e1',
        name: 'Live',
        baseUrl: 'https://api.test',
        environment,
        secrets: [],
        variables: []
      }
    ] as never
  });
}

beforeEach(() => {
  let collection = emptyCollection();
  collection = addRequest(collection, { id: 'outside', name: 'Outside' });
  collection = addFolder(collection, { id: 'f', name: 'Users' });
  collection = addRequest(collection, { id: 'one', name: 'One', parentId: 'f' });
  collection = addRequest(collection, { id: 'two', name: 'Two', parentId: 'f' });
  collection = editRequest(collection, 'two', request => ({ ...request, method: 'POST' }));
  showCollection('c1', { name: 'API', collection } as never);
  setEnvironment('staging');
  chooseEnvironment('c1', 'e1');
  api.findRun.mockResolvedValue({});
  api.startRun.mockResolvedValue({ runId: 'run-1' });
  api.readRun.mockResolvedValue(page());
});
afterEach(() => {
  cleanup();
  dropRun(tab);
  useCollectionsStore.setState({ open: {} });
  vi.clearAllMocks();
});

const show = () =>
  render(
    <StrictMode>
      <RunTab payload={tab} isActive />
    </StrictMode>
  );
const start = () => fireEvent.click(screen.getByTestId('http-run-start'));

it('runs the requests of the folder that were not left out', async () => {
  show();
  expect(screen.getAllByTestId('http-run-request')).toHaveLength(2);
  expect(screen.queryByText('Outside')).toBeNull();
  fireEvent.click(screen.getByLabelText('Run One'));
  fireEvent.change(screen.getByLabelText('Iterations'), { target: { value: '3' } });
  expect(screen.getByTestId('http-run-start').textContent).toBe('Run 3 requests');
  start();
  await screen.findByTestId('http-run-report');
  expect(api.startRun).toHaveBeenCalledTimes(1);
  expect(api.startRun.mock.calls[0][0]).toMatchObject({
    ...tab,
    folderName: 'Users',
    environmentId: 'e1',
    requests: [{ id: 'two', request: { method: 'POST' } }],
    options: { iterations: 3, pauseMs: 0, stopsAtFailure: false, failsOnErrorStatus: false }
  });
  expect(dialogs.confirm).not.toHaveBeenCalled();
});

it('asks once on production, with the counts, and starts nothing after a no', async () => {
  setEnvironment('production');
  dialogs.confirm.mockResolvedValue(false);
  show();
  start();
  await waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
  expect(dialogs.confirm.mock.calls[0][0]).toMatchObject({
    message:
      'Live is a production environment, and this run sends 2 requests. 1 of them can change data there.'
  });
  await waitFor(() =>
    expect(screen.getByTestId<HTMLButtonElement>('http-run-start').disabled).toBe(false)
  );
  expect(api.startRun).not.toHaveBeenCalled();
});

it('asks once about the scripts of all its requests, and sends them along', async () => {
  const write = (id: string, text: string) =>
    editCollection('c1', now => editScript(now, id, 'after', text));
  write('one', 'first()');
  write('two', 'second()');
  write('outside', 'not in this run');
  show();
  start();
  const question = () => useScriptReviews.getState().waiting[0];
  await waitFor(() => expect(question()).toBeDefined());
  expect(question()).toMatchObject({
    purpose: 'run',
    scripts: [
      { text: 'first()', requestNames: ['One'] },
      { text: 'second()', requestNames: ['Two'] }
    ]
  });
  act(() => question().answer(false));
  await waitFor(() =>
    expect(screen.getByTestId<HTMLButtonElement>('http-run-start').disabled).toBe(false)
  );
  expect(api.startRun).not.toHaveBeenCalled();

  start();
  await waitFor(() => expect(question()).toBeDefined());
  act(() => question().answer(true));
  await screen.findByTestId('http-run-report');
  expect(api.allowScripts).toHaveBeenCalledExactlyOnceWith(['first()', 'second()']);
  expect(api.startRun.mock.calls[0][0].requests).toMatchObject([
    { scripts: { after: { text: 'first()' } } },
    { scripts: { after: { text: 'second()' } } }
  ]);
});

it('starts nothing when a script changed while the question was open', async () => {
  const write = (text: string) =>
    editCollection('c1', now => editScript(now, 'one', 'before', text));
  write('read()');
  show();
  start();
  const question = () => useScriptReviews.getState().waiting[0];
  await waitFor(() => expect(question()).toBeDefined());
  act(() => {
    write('other()');
    question().answer(true);
  });
  expect((await screen.findByRole('alert')).textContent).toContain('was changed while');
  expect(api.startRun).not.toHaveBeenCalled();
});

it('shows the rows of a file, and lets go of them with the tab', async () => {
  api.pickRunData.mockResolvedValue({
    dataId: 'd1',
    name: 'users.csv',
    columns: ['user', 'baseUrl'],
    rowCount: 2,
    firstRows: [
      ['ann', undefined],
      ['bob', 'x']
    ]
  });
  const { unmount } = show();
  fireEvent.click(screen.getByRole('button', { name: 'Choose a data file…' }));
  const shown = await screen.findByTestId('http-run-data');
  expect(shown.textContent).toContain('2 rows');
  expect(shown.textContent).toContain('ann');
  expect(shown.textContent).toContain('no value');
  expect(shown.textContent).toContain('The column baseUrl is not used');
  expect(screen.getByTestId('http-run-start').textContent).toBe('Run 4 requests');
  expect(api.forgetRunData).not.toHaveBeenCalled();
  unmount();
  await waitFor(() => expect(api.forgetRunData).toHaveBeenCalledWith('d1'));
});

it('runs once for each row of a query, and asks first when that changes data', async () => {
  setEnvironment('staging');
  api.queryRunData.mockResolvedValue({
    dataId: 'q1',
    name: 'Database query',
    isFromQuery: true,
    columns: ['name'],
    rowCount: 300,
    firstRows: [['ann']]
  });
  dialogs.confirm.mockResolvedValue(false);
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Use a database query…' }));
  fireEvent.change(screen.getByLabelText('Query'), {
    target: { value: 'SELECT name FROM people' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Get the rows' }));
  await screen.findByTestId('http-run-data');
  expect(api.queryRunData).toHaveBeenCalledWith({
    connectionId: 'db',
    sql: 'SELECT name FROM people'
  });
  start();
  await waitFor(() => expect(dialogs.confirm).toHaveBeenCalled());
  expect(dialogs.confirm.mock.calls[0][0].message).toBe(
    'The query found 300 rows, so this run sends up to 600 requests. 300 of them can change data there.'
  );
  expect(api.startRun).not.toHaveBeenCalled();
});

it('follows a run, filters what failed, and says why', async () => {
  show();
  start();
  await screen.findByTestId('http-run-report');
  expect(screen.getByTestId('http-run-state').textContent).toBe('Running, 0 of 2');
  api.readRun.mockResolvedValue(
    page({
      info: undefined,
      state: 'finished',
      endedAt: 3000,
      totals: { planned: 2, passed: 1, failed: 1, checksPassed: 0, checksFailed: 1 },
      entries: [
        { iteration: 1, request: 0, status: 200, timeMs: 5 },
        {
          iteration: 1,
          request: 1,
          status: 500,
          timeMs: 7,
          checksPassed: 0,
          checksFailed: 1,
          failure: {
            kind: 'checks',
            url: 'https://api.test/two',
            checks: [{ id: 'k', subject: 'Status', demand: 'is 200', isPassed: false }]
          }
        }
      ]
    })
  );
  await act(() => followRun('run-1'));
  expect(screen.getByTestId('http-run-state').textContent).toContain('Finished in');
  expect(screen.getAllByTestId('http-run-entry')).toHaveLength(2);
  fireEvent.click(screen.getByRole('radio', { name: 'Failed (1)' }));
  const [failed] = screen.getAllByTestId('http-run-entry');
  expect(failed.textContent).toContain('Deep / Two');
  expect(failed.textContent).toContain('Status is 200');
  fireEvent.click(failed);
  expect((await screen.findByTestId('http-run-detail')).textContent).toContain(
    'https://api.test/two'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save as JUnit XML' }));
  expect(api.exportRun).toHaveBeenCalledWith('run-1', 'junit');
});

it('asks what the run asks', async () => {
  const ask = {
    askId: 4,
    origin: 'https://other.test',
    secrets: ['key'],
    sendsFiles: false,
    isRedirect: false,
    canRemember: true
  };
  api.readRun.mockResolvedValue(page({ ask }));
  show();
  start();
  const report = await screen.findByTestId('http-run-report');
  expect(report.textContent).toContain('https://other.test');
  expect(screen.getByTestId('http-run-state').textContent).toContain('Waiting for your answer');
  fireEvent.click(screen.getByRole('button', { name: /^(Send|Allow)/ }));
  await waitFor(() =>
    expect(api.answerRun).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1', askId: 4, isAllowed: true })
    )
  );
});

it('shows its report again after the window was loaded again', async () => {
  api.findRun.mockResolvedValue({ runId: 'run-0' });
  show();
  await screen.findByTestId('http-run-report');
  expect(api.readRun).toHaveBeenCalledWith('run-0', 0);
});

it('ends a run whose tab was closed while it started', async () => {
  const started = Promise.withResolvers<{ runId: string }>();
  api.startRun.mockReturnValue(started.promise);
  show();
  start();
  await waitFor(() => expect(api.startRun).toHaveBeenCalled());
  cleanup();
  dropRun(tab);
  await act(async () => started.resolve({ runId: 'run-late' }));
  expect(api.discardRun).toHaveBeenCalledWith('run-late');
  expect(api.readRun).not.toHaveBeenCalled();
});

it('starts nothing once its tab was closed under the question', async () => {
  setEnvironment('production');
  const answered = Promise.withResolvers<boolean>();
  dialogs.confirm.mockReturnValue(answered.promise);
  show();
  start();
  await waitFor(() => expect(dialogs.confirm).toHaveBeenCalled());
  cleanup();
  await act(async () => answered.resolve(true));
  expect(api.startRun).not.toHaveBeenCalled();
});

it('offers to end another run of the collection', async () => {
  api.findRun.mockResolvedValue({ runningId: 'elsewhere' });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel that run' }));
  await waitFor(() => expect(api.cancelRun).toHaveBeenCalledWith('elsewhere'));
});

it('keeps the entries of a report that main no longer has', async () => {
  show();
  start();
  await screen.findByTestId('http-run-report');
  api.readRun.mockResolvedValue(undefined);
  await act(() => followRun('run-1'));
  expect(screen.getByTestId('http-run-report').textContent).toContain('ended from outside');
});

describe('requests with their own environment', () => {
  const useOwn = (id: string, environmentId: string) =>
    editCollection('c1', now => chooseItemEnvironment(now, id, environmentId));
  const list = (kind: 'production' | 'staging') => {
    const base = { baseUrl: 'https://api.test', secrets: [], variables: [] };
    const environments = [
      { ...base, id: 'e1', name: 'Staging', environment: 'staging' },
      { ...base, id: 'e2', name: 'Other', environment: kind }
    ];
    useEnvironmentsStore.setState({ environments: environments as never });
    api.listEnvironments.mockResolvedValue(environments);
  };

  it('asks one question that names every environment and its number of requests', async () => {
    list('production');
    useOwn('two', 'e2');
    dialogs.confirm.mockResolvedValue(true);
    show();
    start();
    await screen.findByTestId('http-run-report');
    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
    const { message } = dialogs.confirm.mock.calls[0][0];
    expect(message).toContain('Staging: 1 request\nOther (production): 1 request, 1 of them');
    expect(api.startRun.mock.calls[0][0]).toMatchObject({
      environmentId: 'e1',
      environmentName: 'Staging',
      requests: [{ id: 'one' }, { id: 'two', environment: { id: 'e2', name: 'Other' } }]
    });
    expect(api.startRun.mock.calls[0][0].requests[0].environment).toBeUndefined();
  });

  it('lists the other environments and their number of requests before it starts', () => {
    list('production');
    show();
    const others = () => screen.queryByTestId('http-run-environments')?.textContent;
    expect(others()).toBeUndefined();
    act(() => useOwn('two', 'e2'));
    expect(others()).toMatch(/Other\s*PROD\s*1 request$/);
    fireEvent.change(screen.getByLabelText('Iterations'), { target: { value: '3' } });
    expect(others()).toMatch(/3 requests$/);
    // What is wrong elsewhere says nothing about the number.
    const pause = screen.getByLabelText('Pause between requests (ms)');
    fireEvent.change(pause, { target: { value: 'x' } });
    expect(others()).toMatch(/3 requests$/);
    fireEvent.change(pause, { target: { value: '0' } });
    expect(others()).not.toContain('Staging');
    act(() => useOwn('one', 'gone'));
    act(() => useEnvironmentsStore.setState({ hasLoaded: true }));
    expect(others()).toMatch(/Not on this device\s*3 requests/);
    fireEvent.click(screen.getByLabelText('Run Two'));
    expect(others()).not.toContain('Other');
  });

  it('asks nothing without production, and calls the run by the one they share', async () => {
    list('staging');
    useOwn('f', 'e2');
    show();
    start();
    await screen.findByTestId('http-run-report');
    expect(dialogs.confirm).not.toHaveBeenCalled();
    const started = api.startRun.mock.calls[0][0];
    expect(started).toMatchObject({ environmentId: 'e2', environmentName: 'Other' });
    expect(started.requests[1].environment).toBeUndefined();
  });

  it('stops before any question when one is not on this device', async () => {
    list('production');
    useOwn('one', 'gone');
    show();
    start();
    expect((await screen.findByRole('alert')).textContent).toContain('One: The environment that');
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(api.startRun).not.toHaveBeenCalled();
  });

  it('does not start when an environment changed behind the question', async () => {
    list('production');
    useOwn('two', 'e2');
    dialogs.confirm.mockImplementationOnce(async () => {
      useOwn('one', 'e2');
      return true;
    });
    show();
    start();
    expect((await screen.findByRole('alert')).textContent).toContain('was changed while');
    expect(api.startRun).not.toHaveBeenCalled();
  });
});
