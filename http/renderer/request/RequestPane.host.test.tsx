// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    listCaptured: vi.fn()
  }
}));
// It reads the host's connections, whose store wants the app's bridge.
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
import { chooseItemEnvironment } from '@ext/http/shared/collectionEdits';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import {
  editCollection,
  getOpenCollection,
  showCollection
} from '../collections/collections.store';
import { chooseEnvironment } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { dropHeldCredentials } from './heldCredentials.store';
import { RequestPane } from './RequestPane';
import { dropSends } from './sends.store';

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
const goTo = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));

beforeEach(() => {
  for (const mock of Object.values(httpApi)) mock.mockReset().mockResolvedValue(undefined);
  httpApi.listEnvironments.mockResolvedValue([environment]);
  httpApi.send.mockResolvedValue({ kind: 'cancelled' });
  useEnvironmentsStore.setState({ environments: [environment] });
  dropSends('c1');
  dropHeldCredentials('c1');
  chooseEnvironment('c1', undefined);
  open();
});
afterEach(cleanup);

describe('the URL', () => {
  it('is one with the parameters', () => {
    show();
    type('URL', 'https://a.test/?page=2');
    expect(request()).toMatchObject({
      url: 'https://a.test/',
      params: [{ name: 'page', value: '2' }]
    });
    type('Value of page', '3');
    expect(screen.getByLabelText<HTMLInputElement>('URL').value).toBe('https://a.test/?page=3');
  });

  it('gives a login to the sign-in, and saves none of it', () => {
    show();
    type('URL', 'https://me:hunter2@a.test/x');
    expect(request()).toMatchObject({
      url: 'https://a.test/x',
      auth: { kind: 'basic', username: 'me', password: '' }
    });
    expect(JSON.stringify(getOpenCollection('c1')?.collection)).not.toContain('hunter2');
    // It is shown where the login went.
    expect(screen.getByLabelText<HTMLInputElement>('Password').value).toBe('hunter2');
  });

  it('has the focus in a new request, and sends with Enter', async () => {
    open({ url: '' });
    show();
    const field = screen.getByLabelText('URL');
    expect(document.activeElement).toBe(field);
    type('URL', 'https://a.test/x');
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(httpApi.send).toHaveBeenCalledOnce());
  });

  it('leaves the focus where it is in a request that has a URL', () => {
    show();
    expect(document.activeElement).toBe(document.body);
  });

  it('does not save a password while it is typed', () => {
    show();
    type('URL', 'https://me:hunt');
    expect(screen.getByLabelText<HTMLInputElement>('URL').value).toBe('https://me:hunt');
    expect(request().url).toBe('https://a.test');
    // What is on screen is not what would be sent.
    fireEvent.click(screen.getByTestId('http-request-send'));
    expect(screen.getByText(/The URL is not saved yet/)).toBeTruthy();
    expect(httpApi.send).not.toHaveBeenCalled();
  });

  it('leaves a cURL command that is pasted to the import, and other text to the field', () => {
    show();
    const paste = (text: string) =>
      fireEvent.paste(screen.getByLabelText('URL'), { clipboardData: { getData: () => text } });
    importCurlInto.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(paste('curl https://b.test')).toBe(false);
    expect(importCurlInto).toHaveBeenLastCalledWith(
      { collectionId: 'c1', requestId: 'r1' },
      'curl https://b.test'
    );
    expect(paste('https://b.test')).toBe(true);
  });

  it('refuses a key before the host, and saves the URL without it', () => {
    show();
    type('URL', 'https://sk_live_1:@a.test/v1');
    expect(request().url).toBe('https://a.test/v1');
    expect(request().auth).toBeUndefined();
    expect(screen.getByText(/enter it under Sign-in/)).toBeTruthy();
  });
});

describe('a typed credential', () => {
  it('asks for an environment before it is sent', async () => {
    open({ auth: { kind: 'bearer', token: '' } });
    show();
    goTo(/Sign-in/);
    type('Token', 'sk-live-1');
    fireEvent.click(screen.getByTestId('http-request-send'));
    await waitFor(() => expect(screen.getByText(/Choose an environment first/)).toBeTruthy());
    expect(screen.getByText('Nothing was sent')).toBeTruthy();
    expect(httpApi.send).not.toHaveBeenCalled();
  });

  it('is a secret of the environment by the time the request is sent', async () => {
    httpApi.addSecrets.mockResolvedValue(['apiToken']);
    chooseEnvironment('c1', 'e1');
    open({ auth: { kind: 'bearer', token: '' } });
    show();
    goTo(/Sign-in/);
    type('Token', 'sk-live-1');
    fireEvent.keyDown(screen.getByLabelText('Token'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(httpApi.send).toHaveBeenCalledOnce());
    expect(httpApi.send.mock.calls[0][0].request.auth).toEqual({
      kind: 'bearer',
      token: '{{apiToken}}'
    });
  });
});

it('does not miss a token that was typed and is no secret yet', async () => {
  const problems = [{ place: 'sign-in', kind: 'sign-in-incomplete', missing: 'token' }];
  httpApi.preview.mockResolvedValue({ ok: false, problems });
  open({ auth: { kind: 'bearer', token: '' } });
  show();
  goTo(/Sign-in/);
  await screen.findByText('Enter the token of the sign-in.');
  type('Token', 'sk-live-1');
  expect(screen.queryByText('Enter the token of the sign-in.')).toBeNull();
});

it('shows what is wrong beside its field, and goes there after Send', async () => {
  const problems = [{ place: 'header', kind: 'unknown-variable', name: 'gone', fieldId: 'h1' }];
  httpApi.preview.mockResolvedValue({ ok: false, problems });
  httpApi.send.mockResolvedValue({ kind: 'problems', problems });
  open({ headers: [{ id: 'h1', name: 'X-A', value: '{{gone}}' }] });
  show();
  fireEvent.click(screen.getByTestId('http-request-send'));
  await waitFor(() => expect(screen.getByTestId('http-section-headers')).toBeTruthy());
  await waitFor(() =>
    expect(screen.getByTestId('http-section-headers').textContent).toContain(
      '{{gone}} has no value.'
    )
  );
});

it('asks before a secret goes to another address', async () => {
  const ask = {
    origin: 'https://b.test',
    secrets: ['token'],
    sendsFiles: false,
    isRedirect: false,
    canRemember: true
  };
  httpApi.send.mockResolvedValue({ kind: 'ask', ask });
  httpApi.answer.mockResolvedValue({ kind: 'cancelled' });
  show();
  fireEvent.click(screen.getByTestId('http-request-send'));
  const panel = await screen.findByTestId('http-ask');
  expect(panel.textContent).toContain('https://b.test');
  expect(panel.textContent).toContain('the secret token');
  fireEvent.click(screen.getByRole('checkbox', { name: /Always allow/ }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Send' }).at(-1) as HTMLElement);
  await waitFor(() =>
    expect(httpApi.answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ isAllowed: true, shouldRemember: true })
    )
  );
});

it('takes a method that is not in the list', async () => {
  show();
  prompt.mockResolvedValueOnce(null).mockResolvedValueOnce(' propfind ');
  const pickOther = async () => {
    fireEvent.click(screen.getByTestId('http-request-method'));
    const other = await screen.findByRole('option', { name: 'Other…' });
    fireEvent.pointerDown(other);
    fireEvent.pointerUp(other);
    fireEvent.click(other);
  };
  await pickOther();
  expect(request().method).toBe('GET');
  await pickOther();
  expect(prompt).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(request().method).toBe('PROPFIND'));
  const { validator } = prompt.mock.lastCall?.[0] as {
    validator: (value: string) => { isValid: boolean };
  };
  expect(['PURGE', 'a b', 'connect', ''].map(value => validator(value).isValid)).toEqual([
    true,
    false,
    false,
    false
  ]);
});

it('keeps what a body held while its kind changes', async () => {
  open({ body: { kind: 'json', text: '{"a":1}' } });
  show();
  expect(await screen.findByLabelText('Body')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Form' }));
  expect(request().body).toEqual({ kind: 'form', fields: [] });
  fireEvent.click(screen.getByRole('radio', { name: 'JSON' }));
  expect(request().body).toEqual({ kind: 'json', text: '{"a":1}' });
});

it('says that a password in a body is saved as plain text', async () => {
  open({ body: { kind: 'json', text: '{"password":"{{pw}}"}' } });
  show();
  const body = await screen.findByLabelText('Body');
  const warning = /looks like a credential/;
  expect(screen.queryByText(warning)).toBeNull();
  fireEvent.change(body, { target: { value: '{"password":"hunter2"}' } });
  expect(await screen.findByText(warning)).toBeTruthy();
});

it('previews once the user stops typing', async () => {
  vi.useFakeTimers();
  try {
    show();
    type('URL', 'https://a.test/1');
    type('URL', 'https://a.test/12');
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(httpApi.preview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        request: expect.objectContaining({ url: 'https://a.test/12' }) as unknown
      })
    );
  } finally {
    vi.useRealTimers();
  }
});

it('marks the scripts part when an import kept some, and shows them there', async () => {
  const collection = getOpenCollection('c1')!.collection;
  const importedScripts = [{ listen: 'test', text: 'kept()' }];
  const items = collection.items.map(item => ({ ...item, importedScripts }));
  show();
  expect(screen.queryByRole('img', { name: /scripts from an import/ })).toBeNull();
  act(() => editCollection('c1', now => ({ ...now, items })));
  expect(screen.getByRole('img', { name: /scripts from an import/ })).toBeTruthy();
  goTo(/Scripts/);
  expect((await screen.findByTestId('http-imported-scripts')).textContent).toContain('kept()');
});

describe('the environment', () => {
  const live = { ...environment, id: 'e2', name: 'Live', environment: 'production' };
  const item = () => {
    const found = getOpenCollection('c1')?.collection.items[0];
    return found?.kind === 'request' ? found : undefined;
  };

  it('can be one of its own, which the pane then uses', async () => {
    useEnvironmentsStore.setState({ environments: [environment, live as never], hasLoaded: true });
    chooseEnvironment('c1', 'e1');
    show();
    goTo(/Environment/);
    const picker = screen.getByTestId('http-item-environment');
    expect(picker.textContent).toContain('As the collection says (Staging)');
    act(() => editCollection('c1', now => chooseItemEnvironment(now, 'r1', 'e2')));
    expect(picker.textContent).toContain('Live');
    expect(item()?.environment?.environmentId).toBe('e2');
    expect(screen.getByTestId('http-environment-note').textContent).toContain('Live');
    expect(screen.getByTestId('http-request-bar').dataset.production).toBe('true');
    await waitFor(() =>
      expect(httpApi.preview.mock.lastCall?.[0]).toMatchObject({ environmentId: 'e2' })
    );
  });

  it('says when it is not on this device, and asks main nothing about it', () => {
    editCollection('c1', now => chooseItemEnvironment(now, 'r1', 'gone'));
    useEnvironmentsStore.setState({ hasLoaded: true });
    chooseEnvironment('c1', 'e1');
    show();
    expect(screen.getByTestId('http-environment-missing').textContent).toContain(
      'not on this device'
    );
    expect(httpApi.preview).not.toHaveBeenCalled();
  });

  it('customises values, and keeps a credential out of them', () => {
    chooseEnvironment('c1', 'e1');
    show();
    goTo(/Environment/);
    fireEvent.click(screen.getByRole('button', { name: /^Add/ }));
    type('Value name', 'password');
    type('Value of password', 'hunter2');
    expect(JSON.stringify(getOpenCollection('c1')?.collection)).not.toContain('hunter2');
    expect(screen.getByTestId('http-environment-note').textContent).toContain('{{password}}');
  });
});
