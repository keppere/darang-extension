// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const { api, copy, alert, confirm } = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  alert: vi.fn(async () => undefined),
  copy: vi.fn(async (_text: string) => ({ success: true })),
  api: {
    send: vi.fn(),
    cancel: vi.fn(async () => {}),
    discard: vi.fn(async () => {}),
    openBodyView: vi.fn(),
    indexBody: vi.fn(),
    searchBody: vi.fn(),
    readBody: vi.fn(),
    readImage: vi.fn(),
    saveBody: vi.fn(async () => true),
    listCookies: vi.fn(),
    revealCookie: vi.fn(),
    removeCookies: vi.fn()
  }
}));
vi.mock('../http.api', () => ({ httpApi: api }));
vi.mock('@host/renderer/uiState', () => ({
  hostDialogs: { alert, confirm },
  writeHostClipboardText: copy
}));

import { rowsOf } from '@ext/http/shared/bodyRows';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { HttpReply, HttpSendOutcome } from '@ext/http/shared/send.types';
import { dropSends, startSend } from '../request/sends.store';
import { useEnvironmentsStore } from '../environments.store';
import { ResponsePane } from './ResponsePane';

const REF = { collectionId: 'c', requestId: 'r' };
const TEXTS: Record<string, string> = {};
const onDownload = vi.fn();
const onSend = vi.fn();
const environment = { id: 'e1', name: 'Staging' } as HttpEnvironmentSummary;

const hop = (fields: Partial<HttpReply['hops'][number]> = {}): HttpReply['hops'][number] => ({
  method: 'GET',
  url: 'https://api.test/users',
  headers: [{ name: 'Authorization', value: 'Bearer ••••' }],
  droppedHeaders: [],
  status: 200,
  timings: { total: 40 },
  ...fields
});

function replyWith(
  text: string,
  body: Partial<HttpReply['body']> = {},
  fields: Partial<HttpReply> = {}
): { kind: 'reply'; reply: HttpReply } {
  TEXTS.raw = text;
  return {
    kind: 'reply',
    reply: {
      replyId: 'raw',
      status: 200,
      statusText: 'OK',
      httpVersion: '1.1',
      headers: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Set-Cookie', value: 'session=abc' }
      ],
      hops: [hop()],
      timings: { waiting: 30, total: 40 },
      body: {
        size: text.length,
        isText: true,
        contentType: 'application/json',
        firstPart: { text, start: 0, end: text.length },
        ...body
      },
      ...fields
    }
  };
}

const request = {
  request: { method: 'GET', url: '', params: [], headers: [] },
  collectionVariables: []
};

async function show(outcome: HttpSendOutcome, environmentId?: string) {
  api.send.mockResolvedValueOnce(outcome);
  render(
    <StrictMode>
      <ResponsePane requestRef={REF} isSocket={false} onSend={onSend} onDownload={onDownload} />
    </StrictMode>
  );
  await act(() => startSend(REF, { ...request, environmentId }));
}
const bodyRows = () => screen.queryAllByTestId('http-body-row').map(row => row.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole('radio', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  useEnvironmentsStore.setState({ environments: [environment] });
  api.indexBody.mockImplementation(async (id: string) => {
    const rows = rowsOf(TEXTS[id], false);
    const lines = rows.filter(({ isContinued }) => !isContinued).length;
    const longestRow = Math.max(0, ...rows.map(({ text }) => text.length));
    const page = { start: 0, end: TEXTS[id].length, rows: rows.length, lines, isContinued: false };
    return { pages: [page], longestRow };
  });
  api.readBody.mockImplementation(async (id: string, start: number, length: number) => {
    const text = TEXTS[id].slice(start, start + length);
    return { text, start, end: start + text.length };
  });
  api.openBodyView.mockImplementation(async (_id: string, view: { kind: string }) => {
    TEXTS[view.kind] = view.kind === 'formatted' ? '{\n  "id": 7\n}' : '[\n  7\n]';
    return { ok: true, viewId: view.kind, count: view.kind === 'filter' ? 1 : undefined };
  });
});
afterEach(() => {
  cleanup();
  dropSends(REF.collectionId);
});

describe('the response pane', () => {
  it('says what to do before anything was sent', () => {
    render(
      <StrictMode>
        <ResponsePane requestRef={REF} isSocket={false} onSend={onSend} onDownload={onDownload} />
      </StrictMode>
    );
    expect(screen.getByText('Send the request to see its reply here.')).toBeDefined();
  });

  it('shows a reply formatted, and as it came', async () => {
    await show(replyWith('{"id":7}'));
    await waitFor(() => expect(bodyRows()).toEqual(['{', '  "id": 7', '}']));
    expect(screen.getByTestId('http-response-status').textContent).toBe('200 OK40 ms8 B');
    choose('As it came');
    await waitFor(() => expect(bodyRows()).toEqual(['{"id":7}']));
    press('Copy the body');
    await waitFor(() => expect(copy).toHaveBeenCalledWith('{"id":7}'));
  });

  it('filters, and says what is wrong with a filter', async () => {
    await show(replyWith('{"id":7}'));
    const field = screen.getByLabelText('Filter by JSONPath');
    fireEvent.change(field, { target: { value: '$.id' } });
    await waitFor(() => expect(bodyRows()).toEqual(['[', '  7', ']']));
    expect(screen.getByText('1 value')).toBeDefined();
    api.openBodyView.mockResolvedValue({ ok: false, reason: 'bad-filter', message: 'No end.' });
    fireEvent.change(field, { target: { value: '$[' } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('No end.'));
  });

  it('gives no count of a filter that is still being read, and says that it formats', async () => {
    await show(replyWith('{"id":7}'));
    const field = screen.getByLabelText('Filter by JSONPath');
    fireEvent.change(field, { target: { value: '$.id' } });
    await screen.findByText('1 value');
    fireEvent.change(field, { target: { value: '$.other' } });
    expect(screen.queryByText('1 value')).toBeNull();
    cleanup();
    api.openBodyView.mockReturnValue(new Promise(() => undefined));
    await show(replyWith('{"id":7}'));
    expect(screen.getByText('Formatting the body…')).toBeDefined();
  });

  it('asks for no view of a body that is not there', async () => {
    await show(replyWith('{}', { savedTo: '/home/me/users.json' }));
    cleanup();
    await show(replyWith('', {}));
    await act(() => new Promise(resolve => setTimeout(resolve, 5)));
    expect(api.openBodyView).not.toHaveBeenCalled();
  });

  it('says when a download has a secret in plain text', async () => {
    await show(replyWith('{}', { savedTo: '/home/me/users.json', savedSecrets: 'found' }));
    expect(screen.getByTestId('http-body-saved').textContent).toMatch(/secret in plain text/);
    cleanup();
    await show(replyWith('{}', { savedTo: '/home/me/users.json' }));
    expect(screen.getByTestId('http-body-saved').textContent).not.toMatch(/secret/);
  });

  it('finds with Ctrl+F, and leaves other shortcuts with F alone', async () => {
    await show(replyWith('{"id":7}'));
    await waitFor(() => expect(bodyRows()).toHaveLength(3));
    const field = screen.getByLabelText('Search the body');
    const text = screen.getByTestId('http-body-text');
    // The mark of a Mac is in its user agent, which this environment does not have.
    for (const extra of [{ shiftKey: true }, { altKey: true }, { metaKey: true }]) {
      expect(fireEvent.keyDown(text, { key: 'f', ctrlKey: true, ...extra })).toBe(true);
    }
    expect(document.activeElement).not.toBe(field);
    expect(fireEvent.keyDown(text, { key: 'f', ctrlKey: true })).toBe(false);
    expect(document.activeElement).toBe(field);
  });

  it('counts what it finds, and goes from one to the next', async () => {
    const found = (row: number) => ({ pageStart: 0, row, column: 2, length: 1 });
    api.searchBody.mockResolvedValueOnce({ matches: [found(0)], next: 5 });
    api.searchBody.mockResolvedValue({ matches: [found(1)] });
    await show(replyWith('a x\nb x', { contentType: 'text/plain' }));
    const field = screen.getByLabelText('Search the body');
    fireEvent.change(field, { target: { value: 'x' } });
    const count = () => screen.getByTestId('http-body-search-count').textContent;
    await waitFor(() => expect(count()).toBe('1 of 2'));
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(count()).toBe('2 of 2');
    const marks = [...document.querySelectorAll<HTMLElement>('[data-mark]')];
    expect(marks.map(({ dataset }) => dataset.mark)).toEqual(['match', 'current']);
    press('Next match');
    expect(count()).toBe('1 of 2');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByTestId('http-body-search-count')).toBeNull();
  });

  it('keeps the last reply, dimmed, while the next one is on its way', async () => {
    await show(replyWith('{"id":7}'));
    const next = Promise.withResolvers<HttpSendOutcome>();
    api.send.mockReturnValueOnce(next.promise);
    let sending = Promise.resolve();
    act(() => {
      sending = startSend(REF, request);
    });
    expect((await screen.findByRole('status')).textContent).toContain('Sending…');
    expect(screen.getByRole('region', { name: 'Reply' }).getAttribute('aria-busy')).toBe('true');
    expect(screen.getByTestId('http-response-last').className).toContain('opacity-50');
    expect(screen.getByText('200 OK')).toBeDefined();
    await act(async () => {
      next.resolve({ kind: 'cancelled' });
      await sending;
    });
    expect(screen.getByTestId('http-response-last').className).not.toContain('opacity-50');
  });

  it('says what failed, what to try, and what was sent', async () => {
    const message = 'Nothing accepts connections at api.test.';
    await show({ kind: 'failed', message, hops: [hop({ status: undefined })] });
    const alert = screen.getByRole('alert').textContent;
    expect(alert).toContain(message);
    expect(alert).toContain('Check that it is running');
    expect(screen.getByText('https://api.test/users')).toBeDefined();
    cleanup();
    await show({
      kind: 'failed',
      message: 'Nothing was sent: the way through "bastion" could not be opened.',
      hops: [hop({ status: undefined })]
    });
    expect(screen.queryByText('What was sent')).toBeNull();
    expect(screen.queryByText('No reply came')).toBeNull();
  });

  it('lists what must be fixed first', async () => {
    await show({
      kind: 'problems',
      problems: [{ place: 'url', kind: 'unknown-variable', name: 'host' }]
    });
    expect(screen.getByRole('alert').textContent).toContain('URL: {{host}} has no value.');
  });

  it('warns about a body that is not whole, a redirect and a certificate', async () => {
    await show(
      replyWith(
        '{"id"',
        { problem: { kind: 'too-large', limit: 1024 * 1024 } },
        {
          stoppedRedirect: 'https-to-http',
          isSignInRefused: true,
          tls: {
            protocol: 'TLSv1.3',
            cipher: 'x',
            subject: 'api.test',
            issuer: 'me',
            validTo: '2030',
            problem: 'CERT_HAS_EXPIRED'
          }
        }
      )
    );
    const notes = screen.getAllByRole('note').map(({ textContent }) => textContent);
    expect(notes[0]).toContain('it has expired');
    expect(notes[1]).toContain('was not followed');
    expect(notes[2]).toContain('Sign in again');
    expect(notes[3]).toContain('longer than 1 MB');
  });

  it('shows the start as it came when it cannot be formatted', async () => {
    api.openBodyView.mockResolvedValue({ ok: false, reason: 'not-formattable' });
    await show(replyWith('{oops'));
    await waitFor(() => expect(bodyRows()).toEqual(['{oops']));
    expect(screen.getByRole('alert').textContent).toContain('could not be formatted');
  });

  it('hides a session in the headers until it is asked for', async () => {
    await show(replyWith('{}'));
    choose(/Headers/);
    const table = screen.getByTestId('http-headers');
    expect(table.textContent).toContain('application/json');
    expect(table.textContent).not.toContain('session=abc');
    press('Show Set-Cookie');
    expect(table.textContent).toContain('session=abc');
    press('Hide Set-Cookie');
    expect(table.textContent).not.toContain('session=abc');
  });

  it('shows the value of a cookie when asked, and removes one or all', async () => {
    const cookie = (name: string) => ({
      id: name,
      name,
      domain: 'api.test',
      path: '/',
      isHostOnly: true,
      isSecure: true,
      isHttpOnly: false,
      sameSite: 'lax'
    });
    api.listCookies.mockResolvedValue([cookie('one'), cookie('two')]);
    api.revealCookie.mockResolvedValue('secret-value');
    await show(replyWith('{}'), 'e1');
    choose(/Cookies/);
    const list = await screen.findByTestId('http-cookies');
    expect(list.textContent).not.toContain('secret-value');
    press('Show the value of one');
    await waitFor(() => expect(list.textContent).toContain('secret-value'));
    expect(api.revealCookie).toHaveBeenCalledWith('e1', 'one');
    api.listCookies.mockResolvedValue([cookie('two')]);
    press('Remove one');
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    expect(api.removeCookies).toHaveBeenCalledWith('e1', 'one');
    api.listCookies.mockResolvedValue([]);
    press('Remove all');
    await waitFor(() => expect(screen.getByText('This environment has no cookies.')).toBeDefined());
    expect(api.removeCookies).toHaveBeenCalledWith('e1', undefined);
  });

  it('says when a cookie is gone', async () => {
    const cookie = { id: 'one', name: 'one', domain: 'api.test', path: '/' };
    api.listCookies.mockResolvedValue([cookie]);
    api.revealCookie.mockResolvedValue(undefined);
    await show(replyWith('{}'), 'e1');
    choose(/Cookies/);
    const list = await screen.findByTestId('http-cookies');
    press('Show the value of one');
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(list.textContent).toContain('••••');
  });

  it('tells how the reply came about', async () => {
    const hops = [
      hop({ status: 302, proxy: 'http://proxy.test' }),
      hop({ url: 'https://other.test/', droppedHeaders: ['Authorization'], route: 'bastion' })
    ];
    await show(replyWith('{}', {}, { hops }));
    choose(/Details/);
    const details = screen.getByTestId('http-details').textContent;
    expect(details).toContain('Request 2 of 2');
    expect(details).toContain('Not passed onAuthorization');
    expect(details).toContain('Through the proxyhttp://proxy.test');
    expect(details).toContain('Throughbastion');
    expect(details).toContain('Waited for the reply30 ms');
    expect(screen.getByTestId('http-response-status').textContent).toContain('80 ms');
  });

  it('offers to save what is not text, and says where a download went', async () => {
    const zip = { isText: false, contentType: 'application/zip', firstPart: undefined };
    await show(replyWith('PK', zip));
    expect(screen.getByTestId('http-body-binary').textContent).toContain('application/zip');
    press('Save the body to a file');
    await waitFor(() => expect(api.saveBody).toHaveBeenCalledWith('raw', 'users'));
    cleanup();
    await show(replyWith('PK', { ...zip, savedTo: '/home/me/users.zip' }));
    expect(screen.getByTestId('http-body-saved').textContent).toBe('Saved to /home/me/users.zip');
  });

  it('asks before it writes a secret it hides to a file', async () => {
    await show(replyWith('{"you_sent":"Bearer ••••"}'));
    confirm.mockResolvedValueOnce(false);
    press('Save the body to a file');
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(api.saveBody).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    press('Save the body to a file');
    await waitFor(() => expect(api.saveBody).toHaveBeenCalledOnce());
    expect(await screen.findByRole('button', { name: 'Saved' })).toBeTruthy();
  });

  it('looks for a hidden secret past the start of a long body', async () => {
    const firstPart = { text: 'the start', start: 0, end: 9 };
    await show(replyWith('the start', { size: 5_000_000, firstPart }));
    api.searchBody.mockResolvedValueOnce({ matches: [], next: 1_000_000 });
    api.searchBody.mockResolvedValueOnce({ matches: [{ start: 1, end: 5 }] as never });
    confirm.mockResolvedValueOnce(false);
    press('Save the body to a file');
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(api.searchBody.mock.calls).toEqual([
      ['raw', 0, '••••'],
      ['raw', 1_000_000, '••••']
    ]);
    expect(api.saveBody).not.toHaveBeenCalled();
  });

  it('leaves a download to the request it belongs to', () => {
    render(
      <ResponsePane requestRef={REF} isSocket={false} onSend={onSend} onDownload={onDownload} />
    );
    press('Send and download');
    expect(onDownload).toHaveBeenCalledOnce();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('previews a page in a frame that may do nothing', async () => {
    await show(replyWith('<html><script>x()</script><p>Hi</p>', { contentType: 'text/html' }));
    choose('Preview');
    const frame = await screen.findByTestId<HTMLIFrameElement>('http-body-preview');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('<p>Hi</p>');
    expect(frame.getAttribute('srcdoc')).not.toContain('x()');
  });

  it('counts the checks, and says what was expected and what came', async () => {
    await show(
      replyWith(
        '{}',
        {},
        {
          checks: [
            { id: 'a', subject: 'Status', demand: 'is 200', isPassed: true, actual: '200' },
            { id: 'b', subject: '$.id', demand: 'is 7', isPassed: false, actual: '8' },
            {
              id: 'c',
              subject: '$.x',
              demand: 'exists',
              isPassed: false,
              problem: 'Nothing there.'
            }
          ],
          captured: [
            { id: 'd', variable: 'session' },
            { id: 'e', variable: 'other', problem: 'The value is empty.' }
          ]
        }
      )
    );
    choose('Checks (2 of 3 failed)');
    const results = screen.getAllByTestId('http-check-result').map(row => row.textContent);
    expect(results).toEqual(['Status is 200', '$.id is 7It was 8', '$.x existsNothing there.']);
    expect(screen.getAllByTestId('http-capture-result')[1].textContent).toContain('is empty');
  });
});

it('shows what the scripts wrote, beside a reply and after a failure', async () => {
  const scripts: HttpReply['scripts'] = [
    { phase: 'before', logs: [{ level: 'log', text: 'signed' }], notes: [] }
  ];
  await show(replyWith('{}', {}, { scripts }));
  choose('Scripts');
  expect(screen.getByTestId('http-scripts').textContent).toContain('signed');
  cleanup();
  await show({ kind: 'failed', message: 'It failed.', hops: [], scripts });
  expect(screen.getByTestId('http-response-failed').textContent).toContain('signed');
});

it('offers to read scripts that are not allowed here', async () => {
  await show({ kind: 'scripts-not-allowed' });
  press('Read the scripts and send…');
  expect(onSend).toHaveBeenCalledOnce();
});
