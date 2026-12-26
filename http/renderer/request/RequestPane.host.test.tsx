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
const { editEnvironment, showInCollection } = vi.hoisted(() => ({
  editEnvironment: vi.fn(),
  showInCollection: vi.fn()
}));
vi.mock('../environmentMenu', () => ({ editEnvironment }));
vi.mock('../collections/collectionTabs', () => ({ showInCollection }));
vi.mock('../transfer/transferMenu', () => ({
  requestCopyItems: () => [{ label: 'Copy as cURL', onClick: () => {} }]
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
import { chooseItemEnvironment, editRequest } from '@ext/http/shared/collectionEdits';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import {
  editCollection,
  getOpenCollection,
  showCollection
} from '../collections/collections.store';
import { chooseEnvironment } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { dropHeldCredentials } from './heldCredentials.store';
import { useOpenSections } from './openSections.store';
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

function open(request: Partial<HttpRequestTemplate> = {}, collectionId = 'c1'): void {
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
  showCollection(collectionId, {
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
  useOpenSections.setState({ sections: {} });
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

it('says nothing about an address while it is typed, but once that stops', async () => {
  vi.useFakeTimers();
  try {
    httpApi.preview.mockResolvedValue({
      ok: false,
      problems: [{ kind: 'invalid-url', place: 'url' }]
    });
    open({ url: '' });
    show();
    const pause = () => act(() => vi.advanceTimersByTimeAsync(500));
    const problem = () => screen.queryByText('This is not a valid URL.');
    // The empty address of a new request was looked at already.
    await pause();
    expect(httpApi.preview).toHaveBeenCalled();
    for (const text of ['h', 'ht', 'http://']) {
      type('URL', text);
      expect(problem()).toBeNull();
    }
    await pause();
    expect(problem()).not.toBeNull();
    const field = screen.getByLabelText('URL');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-errormessage')).toBe(problem()?.id);
    expect(problem()?.id).toBeTruthy();
    type('URL', 'http://a');
    expect(problem()).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(field.getAttribute('aria-errormessage')).toBeNull();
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

it('stays at its section when the request is moved to another collection', () => {
  open({}, 'c2');
  const { rerender } = render(<RequestPane collectionId="c1" requestId="r1" />);
  goTo(/^Headers/);
  rerender(<RequestPane collectionId="c2" requestId="r1" />);
  expect(screen.getByTestId('http-section-headers')).toBeTruthy();
});

it('is at the section that was open when it is shown again', () => {
  const { unmount } = show();
  goTo(/^Headers/);
  unmount();
  show();
  expect(screen.getByTestId('http-section-headers')).toBeTruthy();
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
    expect(screen.queryByText(/^Uses/)).toBeNull();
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

  it('says the same before a send when the collection names it, and where that is changed', () => {
    useEnvironmentsStore.setState({ hasLoaded: true });
    chooseEnvironment('c1', 'gone');
    show();
    const { textContent } = screen.getByTestId('http-environment-missing');
    expect(textContent).toContain('chosen for the collection is not on this device');
    expect(textContent).toContain('Requests tab');
  });

  it('customises values, and keeps a credential out of them', () => {
    chooseEnvironment('c1', 'e1');
    show();
    goTo(/Environment/);
    fireEvent.click(screen.getByRole('button', { name: /^Add/ }));
    type('Value name', 'password');
    type('Value of password', 'hunter2');
    expect(JSON.stringify(getOpenCollection('c1')?.collection)).not.toContain('hunter2');
    expect(screen.getByRole('tab', { name: /^Environment/ }).textContent).toBe('Environment1');
  });
});

describe('the request bar', () => {
  it('has the copy menu beside the button, also while that is Cancel', async () => {
    let end: (outcome: object) => void = () => {};
    httpApi.send.mockImplementation(() => new Promise(resolve => (end = resolve)));
    chooseEnvironment('c1', 'e1');
    show();
    const copy = screen.getByRole('button', { name: 'Copy request' });
    expect(copy.previousElementSibling).toBe(screen.getByTestId('http-request-send'));
    fireEvent.click(screen.getByTestId('http-request-send'));
    const cancel = await screen.findByTestId('http-request-cancel');
    expect(copy.previousElementSibling).toBe(cancel);
    fireEvent.click(copy);
    expect(await screen.findByText('Copy as cURL')).toBeTruthy();
    await act(async () => end({ kind: 'cancelled' }));
  });

  it('sends for a file from the row of Send, but not twice nor over a WebSocket', async () => {
    let end: (outcome: unknown) => void = () => undefined;
    httpApi.send.mockImplementation(() => new Promise(resolve => (end = resolve)));
    show();
    type('URL', 'https://a.test/report.csv');
    const download = screen.getByRole<HTMLButtonElement>('button', { name: 'Send and download' });
    fireEvent.click(download);
    await waitFor(() => expect(httpApi.send).toHaveBeenCalledOnce());
    expect(httpApi.send.mock.calls[0][0].download).toBeDefined();
    expect(download.disabled).toBe(true);
    await act(async () => end({ kind: 'cancelled' }));
    expect(download.disabled).toBe(false);
    act(() => editCollection('c1', c => editRequest(c, 'r1', r => ({ ...r, socket: {} }))));
    expect(screen.queryByRole('button', { name: 'Send and download' })).toBeNull();
  });

  it('gives the method its colour, closed and in the list', () => {
    show();
    const box = screen.getByRole('combobox', { name: 'Method' });
    expect(box.querySelector('.text-status-success')?.textContent).toBe('GET');
    fireEvent.click(box);
    const colourOf = (name: string) =>
      screen.getByRole('option', { name }).querySelector('.font-mono')?.className;
    expect(colourOf('DELETE')).toContain('text-status-error');
    expect(colourOf('WebSocket')).toContain('text-ai');
    expect(colourOf('Other…')).toBeUndefined();
  });
});

describe('the card of a variable in the URL', () => {
  // Every letter is 10 px wide, and the text starts at 0.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: (text: string) => ({ width: text.length * 10 })
    } as never);
    vi.spyOn(HTMLInputElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 400,
      bottom: 26
    } as DOMRect);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      borderLeftWidth: '0px',
      borderRightWidth: '0px',
      paddingLeft: '0px',
      paddingRight: '0px'
    } as CSSStyleDeclaration);
    useEnvironmentsStore.setState({
      environments: [{ ...environment, secrets: [{ id: 's', name: 'token' }] }] as never,
      hasLoaded: true
    });
    chooseEnvironment('c1', 'e1');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const move = (x: number) => fireEvent.mouseMove(screen.getByLabelText('URL'), { clientX: x });
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  /** Moves there and rests. */
  const hover = (x: number) => {
    move(x);
    wait(300);
  };
  const card = () => screen.queryByTestId('http-variable-card');

  it('says the value and where it is from, and opens the environment', () => {
    open({ url: '{{baseUrl}}/x' });
    show();
    hover(115);
    expect(card()).toBeNull();
    hover(50);
    expect(card()?.textContent).toBe('https://s.testbaseUrl · Staging');
    const field = screen.getByLabelText('URL');
    // Nothing is in the way of a click on the text.
    expect(field.contains(card())).toBe(false);
    fireEvent.click(field);
    expect(editEnvironment).not.toHaveBeenCalled();
    fireEvent.click(card()!.querySelector('button')!);
    expect(editEnvironment).toHaveBeenCalledWith('e1');
    expect(card()).toBeNull();
  });

  it('stays while the pointer is on it, and closes after it left or with Escape', () => {
    open({ url: '{{baseUrl}}/x' });
    show();
    hover(50);
    fireEvent.mouseLeave(screen.getByLabelText('URL'));
    fireEvent.mouseEnter(card()!);
    wait(1000);
    expect(card()).not.toBeNull();
    fireEvent.mouseLeave(card()!);
    wait(1000);
    expect(card()).toBeNull();
    hover(50);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(card()).toBeNull();
  });

  it('does not come for a pointer that passes over a variable, however slowly', () => {
    open({ url: '{{baseUrl}}/x' });
    show();
    for (const x of [20, 30, 40, 50, 60]) {
      move(x);
      wait(200);
      expect(card()).toBeNull();
    }
    fireEvent.mouseLeave(screen.getByLabelText('URL'));
    wait(1000);
    expect(card()).toBeNull();
  });

  it('comes for a hand that trembles, but not for a very slow crossing', () => {
    open({ url: '{{baseUrl}}/x' });
    show();
    const field = screen.getByLabelText('URL');
    for (const [x, y] of [
      [50, 10],
      [51, 10],
      [50, 12],
      [47, 11],
      [50, 10]
    ]) {
      fireEvent.mouseMove(field, { clientX: x, clientY: y });
      wait(60);
    }
    expect(card()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    // 25 px in a second, down through the field.
    for (let y = 0; y <= 26; y++) {
      fireEvent.mouseMove(field, { clientX: 50, clientY: y });
      wait(40);
      expect(card()).toBeNull();
    }
  });

  it('does not come while text is being selected', () => {
    open({ url: '{{baseUrl}}/x' });
    show();
    const field = screen.getByLabelText('URL');
    move(50);
    fireEvent.mouseMove(field, { clientX: 60, buttons: 1 });
    wait(1000);
    expect(card()).toBeNull();
    // Pressed without a move, too.
    move(50);
    fireEvent.mouseDown(field, { clientX: 50, buttons: 1 });
    wait(1000);
    expect(card()).toBeNull();
    hover(50);
    expect(card()).not.toBeNull();
  });

  it('stays inside both edges of the window', () => {
    open({ url: '{{baseUrl}}/x' });
    show();
    hover(50);
    // Its variable starts at 0: 8 px are kept free on the left, whatever it lacks on the right.
    expect(card()!.style.transform).toBe(
      'translateX(max(8px, min(0px, calc(100vw - 8px - 100%))))'
    );
  });

  it('is that of the next variable at once while one is shown', () => {
    open({ url: '{{baseUrl}}{{token}}' });
    show();
    hover(50);
    move(150);
    expect(card()?.textContent).toBe('A secrettoken · Staging');
  });

  it('finds the right one when the URL is scrolled', () => {
    open({ url: '{{baseUrl}}/{{token}}' });
    show();
    screen.getByLabelText('URL').scrollLeft = 100;
    hover(50);
    expect(card()?.textContent).toBe('A secrettoken · Staging');
  });

  it('leads to the values of the request, the collection, or where one can be added', () => {
    open({ url: '{{own}}{{shared}}{{gone}}' });
    editCollection('c1', now => ({
      ...now,
      variables: [{ id: 'v', name: 'shared', value: 'all' }],
      items: now.items.map(item => ({
        ...item,
        environment: { values: [{ id: 'o', name: 'own', value: '7' }] }
      })) as typeof now.items
    }));
    show();
    const openCard = () => fireEvent.click(card()!.querySelector('button')!);
    hover(20);
    expect(card()?.textContent).toBe('7own · this request');
    openCard();
    expect(screen.getByTestId('http-section-environment')).toBeTruthy();
    hover(100);
    expect(card()?.textContent).toBe('allshared · collection C');
    openCard();
    expect(showInCollection).toHaveBeenCalledWith('c1');
    hover(200);
    expect(card()?.textContent).toBe('It has no valuegone · add it to Staging');
    openCard();
    expect(editEnvironment).toHaveBeenCalledWith('e1');
  });
});
