// @vitest-environment happy-dom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpRowsOutcome } from '@ext/http/shared/blocks/rows.types';

const { httpApi, confirm, cloud, openRequestTab } = vi.hoisted(() => ({
  httpApi: {
    send: vi.fn(),
    answer: vi.fn(),
    cancel: vi.fn(async () => {}),
    discard: vi.fn(async () => {}),
    readRows: vi.fn(),
    checkScripts: vi.fn(async (texts: string[]) => texts.map(() => true)),
    allowScripts: vi.fn(),
    listEnvironments: vi.fn()
  },
  confirm: vi.fn(),
  cloud: {
    documents: [] as { id: string; type: string; name: string; content: string }[],
    hasLoaded: true
  },
  openRequestTab: vi.fn()
}));
vi.mock('../environmentMenu', () => ({ editEnvironment: vi.fn() }));
vi.mock('../http.api', () => ({ httpApi }));
vi.mock('@host/renderer/ipc', async original => ({
  ...(await original<object>()),
  extensionIpcAvailable: () => true
}));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm } }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  useCloudDocuments: () => cloud.documents,
  useScopedCloudDocuments: () => cloud.documents,
  useCloudDocumentById: (docId: string) => cloud.documents.find(({ id }) => id === docId),
  useCloudHasLoaded: () => cloud.hasLoaded,
  getCloudSyncState: () => cloud,
  loadCloudDocuments: vi.fn(async () => {
    cloud.hasLoaded = true;
  })
}));
vi.mock('../collections/collectionTabs', () => ({ openRequestTab }));
vi.mock('../response/body/BodyPanel', () => ({
  BodyPanel: ({ reply }: { reply: { replyId: string } }) => <p>body of {reply.replyId}</p>
}));

import { parseCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { chooseItemEnvironment } from '@ext/http/shared/collectionEdits';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { useEnvironmentsStore } from '../environments.store';
import { readWidgetRows } from './readWidgetRows';
import { RequestBlock } from './RequestBlock';
import { rowsProblem } from './rowsProblem';
import { WidgetRequestEditor } from './WidgetRequestEditor';

const environment = (over = {}) =>
  ({
    id: 'e1',
    name: 'Staging',
    projects: [],
    baseUrl: 'https://s.test',
    variables: [],
    secrets: [],
    allowedOrigins: [],
    asksBeforeChanges: true,
    unpickedFiles: [],
    ...over
  }) as unknown as HttpEnvironmentSummary;

const requestItem = (id: string, method: string) => ({
  kind: 'request' as const,
  id,
  name: `The ${id}`,
  request: { method, url: '{{baseUrl}}/x', params: [], headers: [] },
  captures: [{ id: 'cap', variable: 'token', source: 'status' as const }],
  scripts: { before: { text: `run('${id}')` } }
});

const CONFIG = { collectionId: 'c1', requestId: 'read', environmentId: 'e1' };

const reply = {
  kind: 'reply',
  reply: {
    replyId: 'b1',
    status: 200,
    statusText: 'OK',
    headers: [],
    hops: [],
    timings: { total: 5 },
    body: { size: 2, isText: true }
  }
};

/** Makes the saved request name an environment itself. */
function nameOwn(environmentId: string): void {
  const [document] = cloud.documents;
  const parsed = parseCollection(document.content);
  if (!parsed.ok) throw new Error('not readable');
  document.content = serializeCollection(
    chooseItemEnvironment(parsed.collection, 'read', environmentId)
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  cloud.hasLoaded = true;
  cloud.documents = [
    {
      id: 'c1',
      type: 'http-collection',
      name: 'Shop',
      content: serializeCollection({
        type: 'http-collection',
        version: 1,
        variables: [{ id: 'v', name: 'a', value: 'b' }],
        items: [requestItem('read', 'GET'), requestItem('write', 'POST')]
      } as never)
    }
  ];
  useEnvironmentsStore.setState({ environments: [environment()] });
  httpApi.listEnvironments.mockResolvedValue([environment()]);
  httpApi.send.mockResolvedValue(reply);
});
afterEach(cleanup);

describe('the request block', () => {
  const show = (config: Record<string, unknown> = CONFIG, isEditable = true) => {
    const onConfigChange = vi.fn();
    const view = render(
      <StrictMode>
        <RequestBlock config={config} onConfigChange={onConfigChange} isEditable={isEditable} />
      </StrictMode>
    );
    return { onConfigChange, ...view };
  };
  const send = () => act(async () => void fireEvent.click(screen.getByTestId('http-block-send')));

  it('sends nothing by itself, and says that a reply is not saved', () => {
    show();
    expect(screen.getByTestId('http-block-idle').textContent).toContain(
      'not saved in the notebook'
    );
    expect(httpApi.send).not.toHaveBeenCalled();
  });

  it('sends the saved request, shows its reply, and lets go of it with the block', async () => {
    const { unmount, onConfigChange } = show();
    await send();
    expect(httpApi.send).toHaveBeenCalledTimes(1);
    expect(httpApi.send).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'e1', requestId: 'read', collectionId: 'c1' })
    );
    expect(screen.getByTestId('http-block-status').textContent).toContain('200 OK');
    expect(screen.getByText('body of b1')).toBeTruthy();
    expect(onConfigChange).not.toHaveBeenCalled();
    unmount();
    expect(httpApi.discard).toHaveBeenCalledWith(['b1']);
  });

  it('asks before a new address, as the tab does', async () => {
    httpApi.send.mockResolvedValue({
      kind: 'ask',
      ask: {
        origin: 'https://new.test',
        secrets: ['key'],
        sendsFiles: false,
        isRedirect: false,
        canRemember: true
      }
    });
    httpApi.answer.mockResolvedValue(reply);
    show();
    await send();
    expect(screen.getByTestId('http-ask').textContent).toContain('https://new.test');
    const [, allow] = screen.getByTestId('http-ask').querySelectorAll('button');
    await act(async () => void fireEvent.click(allow));
    expect(httpApi.answer).toHaveBeenCalledWith(expect.objectContaining({ isAllowed: true }));
    expect(screen.getByTestId('http-block-status')).toBeTruthy();
  });

  it('sends the scripts of the request, and offers to read one that may not run', async () => {
    httpApi.send.mockResolvedValueOnce({ kind: 'scripts-not-allowed' });
    show();
    await send();
    expect(httpApi.checkScripts).toHaveBeenCalledWith(["run('read')"]);
    expect(httpApi.send.mock.lastCall?.[0]).toMatchObject({
      scripts: { before: { text: "run('read')" } }
    });
    const again = screen.getByRole('button', { name: 'Read the scripts and send…' });
    await act(async () => void fireEvent.click(again));
    expect(httpApi.send).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('http-block-status')).toBeTruthy();
  });

  it('sends a request that names its own environment there', async () => {
    nameOwn('e2');
    const environments = [environment(), environment({ id: 'e2', name: 'Other' })];
    useEnvironmentsStore.setState({ environments });
    httpApi.listEnvironments.mockResolvedValue(environments);
    show();
    await send();
    expect(httpApi.send.mock.lastCall?.[0]).toMatchObject({ environmentId: 'e2' });
  });

  it('says that a script failed, though a reply came', async () => {
    const scripts = [{ phase: 'after', logs: [], notes: [], failure: { message: 'x is gone' } }];
    httpApi.send.mockResolvedValueOnce({ ...reply, reply: { ...reply.reply, scripts } });
    show();
    await send();
    expect(screen.getByText('A script failed: x is gone')).toBeTruthy();
  });

  it('offers to send again, but not without its environment', async () => {
    httpApi.send.mockResolvedValueOnce({ kind: 'scripts-not-allowed' });
    show();
    await send();
    httpApi.listEnvironments.mockResolvedValue([]);
    act(() => useEnvironmentsStore.setState({ environments: [] }));
    await screen.findByTestId('http-block-missing');
    const again = screen.getByRole('button', { name: 'Read the scripts and send…' });
    await act(async () => void fireEvent.click(again));
    expect(httpApi.send).toHaveBeenCalledTimes(1);
  });

  it('asks before a change in production, and a no sends nothing', async () => {
    useEnvironmentsStore.setState({ environments: [environment({ environment: 'production' })] });
    confirm.mockResolvedValue(false);
    show({ ...CONFIG, requestId: 'write' });
    await send();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(httpApi.send).not.toHaveBeenCalled();
  });

  it.each([
    ['collection', { ...CONFIG, collectionId: 'gone' }],
    ['request', { ...CONFIG, requestId: 'gone' }],
    ['environment', { ...CONFIG, environmentId: 'gone' }]
  ])('says when the %s is gone, and changes nothing', async (what, config) => {
    const { onConfigChange } = show(config);
    const missing = await screen.findByTestId('http-block-missing');
    expect(missing.textContent?.toLowerCase()).toContain(what);
    expect(screen.getByTestId<HTMLButtonElement>('http-block-send').disabled).toBe(true);
    expect(onConfigChange).not.toHaveBeenCalled();
  });

  it('does not call a collection gone while documents are loading', () => {
    cloud.hasLoaded = false;
    show({ ...CONFIG, collectionId: 'later' });
    expect(screen.queryByTestId('http-block-missing')).toBeNull();
  });

  it('starts with a choice, and offers none to a reader', () => {
    show({});
    expect(screen.getByTestId('http-reference-fields')).toBeTruthy();
    cleanup();
    show({}, false);
    expect(screen.queryByTestId('http-reference-fields')).toBeNull();
  });
});

describe('choosing the request of a new block', () => {
  function Editable() {
    const [config, setConfig] = useState<Record<string, unknown>>({ collectionId: 'c1' });
    return <RequestBlock config={config} onConfigChange={setConfig} isEditable />;
  }

  it('stays open for the environment, until the request is sent', async () => {
    render(
      <StrictMode>
        <Editable />
      </StrictMode>
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Request' }));
    fireEvent.click(screen.getByText('GET The read'));
    expect(screen.getByRole('combobox', { name: 'Environment' })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByTestId('http-block-send')));
    expect(screen.queryByTestId('http-reference-fields')).toBeNull();
  });
});

describe('the rows of a widget', () => {
  const options = () => ({ signal: new AbortController().signal, maxRows: 100 });
  const rows = (over = {}): HttpRowsOutcome => ({
    kind: 'reply',
    status: 200,
    statusText: 'OK',
    duration: 12.4,
    table: {
      ok: true,
      lists: [{ path: '$.items', count: 3, hasObjects: true }],
      listCount: 1,
      path: '$.items',
      columns: ['day', 'visits', 'constructor'],
      rows: [
        ['"Mon"', '1.50', undefined],
        ['"Tue"', '7', '"x"']
      ],
      rowCount: 3,
      columnCount: 3
    },
    ...over
  });

  it('charts numbers as numbers, and sends no checks, captures or scripts', async () => {
    httpApi.readRows.mockResolvedValue(rows());
    const read = await readWidgetRows({ ...CONFIG, path: '$.items' }, options());
    expect(read.fields.map(({ name, type }) => [name, type])).toEqual([
      ['day', 'text'],
      ['visits', 'number'],
      ['constructor', 'text']
    ]);
    expect(read.rows.map(row => row.visits)).toEqual([1.5, 7]);
    expect(read.rows[0].constructor).toBeUndefined();
    expect(read).toMatchObject({ truncated: true, totalRows: 3, executionTimeMs: 12 });
    expect(httpApi.readRows).toHaveBeenCalledWith({
      sendId: expect.any(String),
      environmentId: 'e1',
      requestId: 'read',
      request: expect.objectContaining({ method: 'GET' }),
      collectionVariables: [expect.objectContaining({ name: 'a' })],
      path: '$.items',
      maxRows: 100
    });
  });

  it.each([
    ['a request', {}],
    ['an environment', { ...CONFIG, environmentId: undefined }],
    ['collection', { ...CONFIG, collectionId: 'gone' }],
    ['its collection', { ...CONFIG, requestId: 'gone' }],
    ['environment', { ...CONFIG, environmentId: 'gone' }]
  ])('names what is missing: %s', async (what, config) => {
    await expect(readWidgetRows(config, options())).rejects.toThrow(what);
    expect(httpApi.readRows).not.toHaveBeenCalled();
  });

  it('refuses a request that names another environment, and says which', async () => {
    nameOwn('e2');
    const environments = [environment(), environment({ id: 'e2', name: 'Live' })];
    useEnvironmentsStore.setState({ environments });
    httpApi.listEnvironments.mockResolvedValue(environments);
    await expect(readWidgetRows(CONFIG, options())).rejects.toThrow('“Live”');
    expect(httpApi.readRows).not.toHaveBeenCalled();
    httpApi.readRows.mockResolvedValue(rows());
    await readWidgetRows({ ...CONFIG, environmentId: 'e2' }, options());
    expect(httpApi.readRows).toHaveBeenCalledOnce();
  });

  it('stops the request when the dashboard lets go of it', async () => {
    const abort = new AbortController();
    const pending = Promise.withResolvers<HttpRowsOutcome>();
    httpApi.readRows.mockReturnValue(pending.promise);
    const read = readWidgetRows(CONFIG, { signal: abort.signal, maxRows: 1 });
    await waitFor(() => expect(httpApi.readRows).toHaveBeenCalled());
    abort.abort();
    expect(httpApi.cancel).toHaveBeenCalledWith(httpApi.readRows.mock.calls[0][0].sendId);
    pending.resolve({ kind: 'cancelled' });
    await expect(read).rejects.toThrow('stopped');
  });

  it('says why there are none', () => {
    const problem = (outcome: HttpRowsOutcome, path?: string) => rowsProblem(outcome, path);
    expect(problem(rows())).toBeUndefined();
    expect(problem(rows(), '$.items')).toBeUndefined();
    expect(problem(rows(), '$.other')).toBe('There is no list at $.other in the reply.');
    expect(problem(rows({ status: 503, statusText: 'Down', table: undefined }))).toBe(
      'The server answered 503 Down.'
    );
    expect(problem(rows({ status: 302, stoppedRedirect: 'other-origin' }))).toContain('redirect');
    expect(problem(rows({ table: { ok: false, reason: 'no-list' } }))).toContain('no list');
    expect(problem({ kind: 'refused', reason: 'changes-data' })).toContain('GET or HEAD');
    expect(problem({ kind: 'refused', reason: 'unknown-address' })).toContain('address');
    expect(problem({ kind: 'failed', message: 'Nobody there.' })).toContain('Nobody there.');
  });
});

describe('the settings of a widget', () => {
  it('offers only requests that read', () => {
    render(
      <StrictMode>
        <WidgetRequestEditor config={CONFIG} onConfigChange={vi.fn()} />
      </StrictMode>
    );
    fireEvent.click(screen.getByText('GET The read'));
    expect(screen.queryByText('POST The write')).toBeNull();
    expect(screen.getAllByText('GET The read').length).toBeGreaterThan(0);
  });
});
