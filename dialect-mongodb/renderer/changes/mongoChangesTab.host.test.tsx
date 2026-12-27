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

const connection = vi.hoisted(() => ({ status: 'connected' }));
const ipc = vi.hoisted(() => ({
  deliver: undefined as ((payload: unknown, ports: readonly MessagePort[]) => void) | undefined,
  invoke: vi.fn()
}));
vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: ipc.invoke,
  onExtensionPort: (_event: string, callback: typeof ipc.deliver) => {
    ipc.deliver = callback;
  }
}));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(() => Promise.resolve({ status: 'connected' }))
}));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { confirm: vi.fn(), alert: vi.fn() } }));

import { hostDialogs } from '@host/renderer/dialogs';
import type { MongoChangesItem, MongoChangesRequest } from '@ext/dialect-mongodb/shared/changes';
import { forgetChanges } from './changesMemory';
import { MongoChangesTab } from './MongoChangesTab';

// ── A worker ──

interface Stream {
  readonly requestId: string;
  readonly req: MongoChangesRequest;
  readonly port: MessagePort;
  isClosed: boolean;
}

let streams: Stream[];
const running = () => streams.filter(({ isClosed }) => !isClosed);
const last = () => running().at(-1) as Stream;

let seq = 0;
async function send(...items: MongoChangesItem[]): Promise<void> {
  last().port.postMessage({ kind: 'batch', seq: ++seq, items, dropped: 0 });
  await act(() => new Promise(resolve => setTimeout(resolve, 20)));
}
async function fail(error: string, errorCode?: string): Promise<void> {
  last().port.postMessage({ kind: 'end', error, errorCode });
  await act(() => new Promise(resolve => setTimeout(resolve, 20)));
}

function change(id: string): MongoChangesItem {
  const documentEjson = JSON.stringify({ _id: id, note: `note of ${id}` });
  const keyEjson = JSON.stringify({ _id: id });
  return {
    kind: 'change',
    change: { operation: 'insert', at: 0, collection: 'orders', keyEjson, documentEjson },
    positionEjson: `after ${id}`
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  forgetChanges('t');
  connection.status = 'connected';
  streams = [];
  ipc.invoke.mockImplementation(async (channel: string, message: Record<string, unknown>) => {
    if (channel === 'mongodb:changes-open') {
      const { port1, port2 } = new MessageChannel();
      const requestId = String(message.requestId);
      const req = message.req as MongoChangesRequest;
      streams.push({ requestId, req, port: port1, isClosed: false });
      ipc.deliver?.({ requestId, streamId: `s-${requestId}` }, [port2]);
      return { streamId: `s-${requestId}` };
    }
    if (channel === 'mongodb:changes-close') {
      const stream = streams.find(({ requestId }) => message.streamId === `s-${requestId}`);
      if (stream) stream.isClosed = true;
      stream?.port.close();
    }
    return undefined;
  });
  // happy-dom lays nothing out, and a virtual list draws only what fits.
  for (const side of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const) {
    vi.spyOn(HTMLElement.prototype, side, 'get').mockReturnValue(800);
  }
});
afterEach(async () => {
  cleanup();
  await waitFor(() => expect(running()).toHaveLength(0));
  vi.restoreAllMocks();
});

const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };
const tab = (collection = 'orders') => (
  <StrictMode>
    <MongoChangesTab tabId="t" isActive payload={{ ...payload, collection }} />
  </StrictMode>
);

async function openTab() {
  const view = render(tab());
  await waitFor(() => expect(running()).toHaveLength(1));
  await send({ kind: 'watching', positionEjson: 'start', isSharded: false });
  return view;
}

const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const shownKeys = () => screen.queryAllByText(/^"\w"$/).map(({ textContent }) => textContent);
const status = () => screen.getByTestId('mongo-changes-status').textContent;

// ── Tests ──

describe('the Changes tab', () => {
  it('shows what changes, and what a change holds', async () => {
    await openTab();
    expect(status()).toBe('Live');
    expect(screen.getByTestId('mongo-changes-empty')).toBeTruthy();
    await send(change('a'), change('b'));
    expect(shownKeys()).toEqual(['"b"', '"a"']);
    fireEvent.doubleClick(screen.getByText('"b"'));
    expect(screen.getByTestId('mongo-change-details').textContent).toContain('"note of b"');
    await send(change('c'));
    expect(screen.getByTestId('mongo-change-details').textContent).toContain('"note of b"');
    click('mongo-changes-clear');
    expect(shownKeys()).toEqual([]);
    expect(screen.queryByTestId('mongo-change-details')).toBeNull();
  });

  it('ends the stream while it is paused and goes on from there', async () => {
    await openTab();
    await send(change('a'));
    click('mongo-changes-pause');
    await waitFor(() => expect(running()).toHaveLength(0));
    expect(status()).toBe('Paused');
    click('mongo-changes-resume');
    await waitFor(() => expect(running()).toHaveLength(1));
    expect(last().req.positionEjson).toBe('after a');
    expect(shownKeys()).toEqual(['"a"']);
  });

  it('does not promise changes from now on while it is paused', async () => {
    await openTab();
    expect(screen.getByTestId('mongo-changes-empty').textContent).toContain('from now on');
    click('mongo-changes-pause');
    expect(screen.getByTestId('mongo-changes-empty').textContent).toContain('once you resume');
    expect(screen.getByTestId('mongo-changes-empty').textContent).not.toContain('from now on');
  });

  it('ends the stream when it closes, and one that was put away goes on', async () => {
    const view = await openTab();
    await send(change('a'));
    view.unmount();
    await waitFor(() => expect(running()).toHaveLength(0));
    render(tab());
    await waitFor(() => expect(running()).toHaveLength(1));
    expect(last().req.positionEjson).toBe('after a');
    expect(shownKeys()).toEqual(['"a"']);
  });

  it('waits for the connection and goes on when it is back', async () => {
    const view = await openTab();
    await send(change('a'));
    connection.status = 'disconnected';
    view.rerender(tab());
    await waitFor(() => expect(running()).toHaveLength(0));
    expect(screen.getByTestId('mongo-changes-disconnected')).toBeTruthy();
    connection.status = 'connected';
    view.rerender(tab());
    await waitFor(() => expect(running()).toHaveLength(1));
    expect(last().req.positionEjson).toBe('after a');
  });

  it('starts afresh under the new name when the collection is renamed', async () => {
    const view = await openTab();
    await send(change('a'));
    view.rerender(tab('sales'));
    await waitFor(() => expect(last()?.req.collection).toBe('sales'));
    await waitFor(() => expect(running()).toHaveLength(1));
    // The server refuses a position in another collection.
    expect(last().req.positionEjson).toBeUndefined();
    expect(shownKeys()).toEqual(['"a"']);
  });

  it('also does so when the stream had ended before the tab got the new name', async () => {
    const view = await openTab();
    await send({ kind: 'over' });
    expect(status()).toBe('Ended');
    await waitFor(() => expect(running()).toHaveLength(0));
    view.rerender(tab('sales'));
    await waitFor(() => expect(running()).toHaveLength(1));
    expect(last().req.collection).toBe('sales');
  });

  it('takes the kinds and the filter to the server', async () => {
    await openTab();
    click('mongo-changes-kinds');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Deletes' }));
    await waitFor(() => expect(last().req.kinds).toEqual(['insert', 'update']));
    const filter = screen.getByTestId('mongo-changes-filter');
    fireEvent.change(filter, { target: { value: '{ "fullDocument.n": ' } });
    fireEvent.keyDown(filter, { key: 'Enter' });
    expect(await screen.findByTestId('mongo-changes-filter-problem')).toBeTruthy();
    fireEvent.change(filter, { target: { value: '{ "fullDocument.n": 1 }' } });
    fireEvent.keyDown(filter, { key: 'Enter' });
    await waitFor(() =>
      expect(last().req.filterEjson).toBe('{"fullDocument.n":{"$numberInt":"1"}}')
    );
    await waitFor(() => expect(running()).toHaveLength(1));
  });

  it('asks before the server runs JavaScript', async () => {
    await openTab();
    vi.mocked(hostDialogs.confirm).mockResolvedValue(false);
    const filter = screen.getByTestId('mongo-changes-filter');
    fireEvent.change(filter, { target: { value: "{ $where: 'true' }" } });
    fireEvent.keyDown(filter, { key: 'Enter' });
    await waitFor(() => expect(hostDialogs.confirm).toHaveBeenCalledTimes(1));
    expect(last().req.filterEjson).toBeUndefined();
  });

  it('explains a standalone server instead of showing an error', async () => {
    await openTab();
    await fail('no change streams', 'MONGO_NO_CHANGE_STREAMS');
    expect(screen.getByTestId('mongo-changes-standalone').textContent).toContain('replica set');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers to start from now when the server forgot what came before', async () => {
    await openTab();
    await fail('Resume of change stream was not possible', 'ChangeStreamHistoryLost');
    expect(screen.queryByTestId('mongo-changes-retry')).toBeNull();
    click('mongo-changes-from-now');
    await waitFor(() => expect(running()).toHaveLength(1));
    expect(last().req.positionEjson).toBeUndefined();
  });
});
