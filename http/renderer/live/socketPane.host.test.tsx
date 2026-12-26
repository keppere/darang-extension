// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';

const { httpApi } = vi.hoisted(() => ({
  httpApi: {
    preview: vi.fn(),
    send: vi.fn(),
    answer: vi.fn(),
    cancel: vi.fn(),
    discard: vi.fn(),
    addSecrets: vi.fn(),
    listEnvironments: vi.fn(),
    signInStatus: vi.fn(),
    pickBodyFile: vi.fn(),
    listCaptured: vi.fn(),
    readLive: vi.fn(),
    readLiveText: vi.fn(),
    sendLive: vi.fn(),
    stopLive: vi.fn()
  }
}));
// It reads the host's connections, whose store wants the app's bridge.
vi.mock('../environmentMenu', () => ({ editEnvironment: vi.fn() }));
vi.mock('../collections/collectionTabs', () => ({ showInCollection: vi.fn() }));
vi.mock('../transfer/transferMenu', () => ({ requestCopyItems: () => [] }));
vi.mock('@ext/http/renderer/database/QueryFields', () => ({ QueryFields: () => null }));
vi.mock('../http.api', () => ({ httpApi }));
vi.mock('@host/renderer/ipc', async original => ({
  ...(await original<object>()),
  onExtensionEvent: () => () => {}
}));
const { importCurlInto } = vi.hoisted(() => ({ importCurlInto: vi.fn() }));
vi.mock('../transfer/importCurl', () => ({ importCurlInto }));
// It brings the host's grid and database stores, which read the bridge when they load.
vi.mock('../response/table/ReplyTable', () => ({ ReplyTable: () => null }));
const { prompt } = vi.hoisted(() => ({
  prompt: vi.fn<(options: object) => Promise<string | null>>()
}));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm: vi.fn(), prompt } }));
vi.mock('@host/renderer/textEditor', () => ({
  TextBox: ({ value, label, onChange }: Record<string, never>) => (
    <textarea
      aria-label={label}
      value={value}
      onChange={event => (onChange as (text: string) => void)(event.target.value)}
    />
  )
}));

import { serializeCollection } from '@ext/http/shared/collectionDocument';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { getOpenCollection, showCollection } from '../collections/collections.store';
import { chooseEnvironment } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { dropHeldCredentials } from '../request/heldCredentials.store';
import { RequestPane } from '../request/RequestPane';
import { dropSends, followLive } from '../request/sends.store';

const environment = {
  id: 'e1',
  name: 'Staging',
  projects: [],
  baseUrl: 'https://s.test',
  variables: [],
  secrets: [],
  allowedOrigins: [],
  asksBeforeChanges: true,
  unpickedFiles: []
} as unknown as HttpEnvironmentSummary;

function open(request: Partial<HttpRequestTemplate> = {}): void {
  const collection = {
    type: 'http-collection' as const,
    version: 1 as const,
    variables: [],
    items: [
      {
        kind: 'request' as const,
        id: 'r1',
        name: 'One',
        request: { method: 'GET', url: 'https://a.test', params: [], headers: [], ...request }
      }
    ]
  };
  const content = serializeCollection(collection);
  showCollection('c1', {
    name: 'C',
    collection,
    saved: collection,
    baseText: content,
    stored: { updatedAt: '1', content },
    replaced: []
  });
}

function request(): HttpRequestTemplate {
  const item = getOpenCollection('c1')?.collection.items[0];
  if (item?.kind !== 'request') throw new Error('no request');
  return item.request;
}

const show = () =>
  render(
    <StrictMode>
      <RequestPane collectionId="c1" requestId="r1" />
    </StrictMode>
  );
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  for (const mock of Object.values(httpApi)) mock.mockReset().mockResolvedValue(undefined);
  httpApi.listEnvironments.mockResolvedValue([environment]);
  httpApi.send.mockResolvedValue({ kind: 'cancelled' });
  useEnvironmentsStore.setState({ environments: [environment] });
  dropSends('c1');
  dropHeldCredentials('c1');
  chooseEnvironment('c1', undefined);
  httpApi.readLive.mockResolvedValue({ entries: [], nextId: 1, firstId: 1 });
  open();
});
afterEach(cleanup);

const sections = () => screen.getAllByRole('tab').map(({ textContent }) => textContent);
const SOCKET = {
  url: 'wss://a.test/live',
  socket: { messages: [{ id: 'm1', name: 'Hello', text: 'hi' }] }
};

/** Presses Connect, and has the connection open. */
async function connect(): Promise<string> {
  httpApi.send.mockReturnValue(new Promise(() => {}));
  fireEvent.click(screen.getByTestId('http-request-send'));
  await waitFor(() => expect(httpApi.send).toHaveBeenCalled());
  const { sendId } = httpApi.send.mock.lastCall?.[0] as { sendId: string };
  act(() => followLive({ kind: 'socket', sendId, liveId: 'live', nextId: 1 }));
  return sendId;
}
const sendButton = () => screen.getByTestId<HTMLButtonElement>('http-message-send');

it('becomes a WebSocket with its address, with the sections of one', () => {
  open({ body: { kind: 'text', text: 'kept' } });
  show();
  type('URL', 'wss://a.test/live');
  expect(request().socket).toBeDefined();
  expect(sections().join()).toMatch(/^Messages.*Params/);
  expect(sections().join()).not.toMatch(/Body|Checks|Examples/);
  expect(screen.getByTestId('http-request-send').textContent).toBe('Connect');
  expect(request().body).toEqual({ kind: 'text', text: 'kept' });
});

it('saves what is typed as a message, and more than one', async () => {
  open({ url: 'wss://a.test', socket: {} });
  show();
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'one' } });
  fireEvent.click(screen.getByRole('button', { name: 'New message' }));
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'two' } });
  expect(request().socket?.messages?.map(({ name, text }) => [name, text])).toEqual([
    ['Message 1', 'one'],
    ['Message 2', 'two']
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Delete Message 2' }));
  expect(request().socket?.messages).toHaveLength(1);
});

it('sends a message only over an open connection, which the user ends', async () => {
  open(SOCKET);
  httpApi.sendLive.mockResolvedValue({ kind: 'sent' });
  show();
  expect(sendButton().disabled).toBe(true);
  await connect();
  expect(sendButton().disabled).toBe(false);
  fireEvent.click(sendButton());
  expect(httpApi.sendLive).toHaveBeenCalledExactlyOnceWith({ liveId: 'live', text: 'hi' });
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
  expect(httpApi.stopLive).toHaveBeenCalledWith('live');
  expect(httpApi.cancel).not.toHaveBeenCalled();
});

it('asks before a secret goes to a server the environment does not name', async () => {
  open(SOCKET);
  const ask = {
    origin: 'https://a.test',
    secrets: ['key'],
    canRemember: true,
    isRedirect: false,
    sendsFiles: false
  };
  httpApi.sendLive
    .mockResolvedValueOnce({ kind: 'ask', ask })
    .mockResolvedValueOnce({ kind: 'sent' });
  show();
  await connect();
  fireEvent.click(sendButton());
  await screen.findByText(/This message goes to/);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(httpApi.sendLive.mock.lastCall?.[0]).toMatchObject({
      text: 'hi',
      allowedSecrets: ['key']
    })
  );
  await waitFor(() => expect(screen.queryByText(/This message goes to/)).toBeNull());
});

it('says why a message was not sent', async () => {
  open(SOCKET);
  httpApi.sendLive.mockRejectedValue(new Error('The connection has ended.'));
  show();
  await connect();
  fireEvent.click(sendButton());
  expect((await screen.findByRole('alert')).textContent).toContain('The connection has ended.');
});

it('forgets a question about a text that has changed since', async () => {
  open(SOCKET);
  httpApi.sendLive.mockResolvedValue({
    kind: 'ask',
    ask: {
      origin: 'https://a.test',
      secrets: ['key'],
      canRemember: true,
      isRedirect: false,
      sendsFiles: false
    }
  });
  show();
  await connect();
  fireEvent.click(sendButton());
  await screen.findByText(/This message goes to/);
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'other' } });
  await waitFor(() => expect(screen.queryByText(/This message goes to/)).toBeNull());
});

it('sends no message over the event stream the request opened before', async () => {
  open();
  show();
  httpApi.send.mockReturnValue(new Promise(() => {}));
  fireEvent.click(screen.getByTestId('http-request-send'));
  await waitFor(() => expect(httpApi.send).toHaveBeenCalled());
  const { sendId } = httpApi.send.mock.lastCall?.[0] as { sendId: string };
  act(() => followLive({ kind: 'stream', sendId, liveId: 'live', nextId: 1 }));
  type('URL', 'wss://a.test/live');
  expect(sendButton().disabled).toBe(true);
});

it('keeps its messages through a method and back, and a method once chosen', async () => {
  open(SOCKET);
  show();
  fireEvent.click(screen.getByTestId('http-request-method'));
  const get = await screen.findByRole('option', { name: 'GET' });
  fireEvent.pointerDown(get);
  fireEvent.pointerUp(get);
  fireEvent.click(get);
  expect(request().socket).toBeUndefined();
  type('URL', 'wss://a.test/live/2');
  expect(request().socket).toBeUndefined();
  type('URL', 'https://a.test');
  type('URL', 'wss://a.test');
  expect(request().socket).toEqual(SOCKET.socket);
});

it('saves protocols as they are typed', async () => {
  open(SOCKET);
  show();
  fireEvent.click(screen.getByRole('tab', { name: /Settings/ }));
  type('Protocols, separated by commas', 'chat, ');
  expect(request().socket?.protocols).toEqual(['chat']);
  expect(screen.getByLabelText<HTMLInputElement>('Protocols, separated by commas').value).toBe(
    'chat, '
  );
});

it('opens no second connection with the keyboard', async () => {
  open(SOCKET);
  show();
  await connect();
  fireEvent.keyDown(screen.getByLabelText('URL'), { key: 'Enter', ctrlKey: true });
  await act(async () => {});
  expect(httpApi.send).toHaveBeenCalledOnce();
});
