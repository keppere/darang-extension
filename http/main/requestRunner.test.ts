import { describe, expect, it, vi } from 'vitest';
import type { HttpCheck } from '../shared/collection.types';
import { parseEnvironment, type HttpEnvironment } from '../shared/environment';
import type { HttpSendRequest } from '../shared/send.types';
import type { RunReadOnlyQuery } from './checks/databaseChecks';
import { CapturedValues } from './capturedValues';
import { OutdatedValues } from './run/outdatedValues';
import { createExchange, createOriginMemory } from './exchange';
import { createRequestRunner } from './requestRunner';
import type { EngineRequest } from './engine/protocol';
import type { TokenOutcome } from './tokens';

function environment(): HttpEnvironment {
  const parsed = parseEnvironment({
    baseUrl: 'https://api.example.com',
    secrets: [{ id: 's1', name: 'key', value: 'hidden-value' }]
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.environment;
}

const sending = (url: string, more: Partial<HttpSendRequest> = {}): HttpSendRequest => ({
  sendId: 'a',
  environmentId: 'e1',
  request: { method: 'GET', url, params: [], headers: [] },
  collectionVariables: [{ id: 'v', name: 'path', value: 'items' }],
  ...more
});

function runner(openEnvironment = async () => environment()) {
  const engine = {
    call: vi.fn(async (): Promise<never> => ({ kind: 'cancelled' }) as never),
    cancel: vi.fn(),
    discard: vi.fn()
  };
  const allowOrigin = vi.fn(async () => {});
  const grantedFiles = {
    ofRequest: (requestId: string) => (requestId === 'r1' ? ['/home/me/a.txt'] : []),
    ofEnvironment: () => []
  };
  const recordEnd = vi.fn(async () => {});
  const accessToken = vi.fn(async (): Promise<TokenOutcome> => ({ kind: 'cancelled' }));
  const captured = new CapturedValues(() => {});
  const sendThroughEngine = createExchange({
    engine,
    rememberOrigin: createOriginMemory(allowOrigin, { debug() {} }),
    userAgent: 'Darang/1',
    captured
  });
  const onAsking = vi.fn();
  const runQuery = vi.fn<RunReadOnlyQuery>(async () => ({
    columns: ['n'],
    types: ['int'],
    rows: [[1]],
    isCut: false
  }));
  return {
    engine,
    onAsking,
    runQuery,
    captured,
    allowOrigin,
    accessToken,
    recordEnd,
    ...createRequestRunner({
      onAsking,
      engine,
      liveSends: { open() {}, close() {} },
      sendThroughEngine,
      signIns: { accessToken },
      openEnvironment,
      history: { start: () => recordEnd },
      captured,
      runQuery,
      scripts: {
        clientOf: () => ({ run: async () => expect.fail('no script was expected') }),
        isAllowed: () => false
      },
      grantedFiles
    })
  };
}

describe('createRequestRunner', () => {
  it('reports every problem and sends nothing', async () => {
    const { send, engine } = runner();
    const request = {
      method: 'GET it',
      url: '{{baseUrl}}/{{nowhere}}',
      params: [],
      headers: [{ id: 'h1', name: 'Host', value: 'x' }],
      body: { kind: 'file' as const, path: '/etc/passwd' }
    };
    expect(await send(sending('', { request }))).toEqual({
      kind: 'problems',
      problems: [
        { place: 'method', kind: 'invalid-method' },
        { place: 'url', kind: 'unknown-variable', name: 'nowhere' },
        { place: 'header', kind: 'reserved-header', name: 'Host', fieldId: 'h1' },
        { place: 'body', kind: 'file-not-picked', path: '/etc/passwd' }
      ]
    });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('does not send what was cancelled while it was being filled in', async () => {
    const opened = Promise.withResolvers<HttpEnvironment>();
    const { send, cancel, engine } = runner(() => opened.promise);
    const outcome = send(sending('{{baseUrl}}'));
    cancel('a');
    opened.resolve(environment());
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('sends a request of a run with the values of its row, and leaves the history alone', async () => {
    const openEnvironment = vi.fn(async () => environment());
    const { sendInRun, engine, recordEnd } = runner(openEnvironment);
    const { request, collectionVariables } = sending('{{baseUrl}}/{{path}}/{{key}}');
    const outcome = await sendInRun(
      { request, collectionVariables },
      {
        turn: { signal: new AbortController().signal, ask: async () => ({ isAllowed: false }) },
        opened: { id: 'e1', environment: environment() },
        row: new Map([
          ['path', 'row'],
          ['key', 'not-the-secret'],
          ['baseUrl', 'https://elsewhere.example']
        ]),
        outdated: new OutdatedValues()
      }
    );
    expect(outcome).toEqual({ kind: 'cancelled' });
    const [, params] = engine.call.mock.calls[0] as unknown as [string, { request: EngineRequest }];
    expect(params.request.request.url.text).toBe('https://api.example.com/row/hidden-value');
    // As it was when the run began.
    expect(openEnvironment).not.toHaveBeenCalled();
    expect(recordEnd).not.toHaveBeenCalled();
  });

  it('does not make another server its own through the values of a request', async () => {
    const { send, engine } = runner(async () => ({
      ...environment(),
      baseUrl: 'https://{{host}}',
      variables: [{ id: 'h', name: 'host', value: 'api.example.com' }]
    }));
    const values = [{ id: 'v1', name: 'host', value: 'elsewhere.example' }];
    await send(sending('{{baseUrl}}/a', { values }));
    const [, params] = engine.call.mock.calls[0] as unknown as [string, { request: EngineRequest }];
    expect(params.request.request.url.text).toBe('https://elsewhere.example/a');
    expect(JSON.stringify(params.request)).toContain('"https://api.example.com"');
    expect(JSON.stringify({ ...params.request, request: undefined })).not.toContain(
      'elsewhere.example'
    );
  });

  it('refuses a credential among the values of a request, for a send, a run and a preview', async () => {
    const { send, sendInRun, preview, engine } = runner();
    const wrong = sending('{{baseUrl}}', {
      values: [{ id: 'v1', name: 'key', value: 'typed' }]
    });
    const problems = [
      { kind: 'literal-credential', name: 'key', fieldId: 'v1', place: 'environment' }
    ];
    expect(await send(wrong)).toEqual({ kind: 'problems', problems });
    expect(await preview(wrong)).toEqual({ ok: false, problems });
    expect(
      await sendInRun(wrong, {
        turn: { signal: new AbortController().signal, ask: async () => ({ isAllowed: false }) },
        opened: { id: 'e1', environment: environment() },
        row: undefined,
        outdated: new OutdatedValues()
      })
    ).toEqual({ kind: 'problems', problems });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('asks the database once the reply is there, with the values it has by then', async () => {
    const { send, engine, runQuery, captured } = runner();
    const reply = { kind: 'reply', reply: { replyId: 'r', status: 200, checks: [] } };
    engine.call.mockImplementation(async () => {
      captured.keep('e1', [{ name: 'orderId', value: '4711' }], 'Order');
      return reply as never;
    });
    const outcome = await send(
      sending('{{baseUrl}}', {
        checks: [
          {
            id: 'c',
            kind: 'database',
            connectionId: 'db',
            query: { text: 'SELECT count(*) FROM orders WHERE id = :orderId' },
            measure: 'first-value',
            operator: 'equals',
            expected: '1'
          }
        ]
      })
    );
    expect(outcome).toMatchObject({ reply: { checks: [{ id: 'c', isPassed: true }] } });
    const [query] = runQuery.mock.calls[0] as unknown as [
      { valueFor: (name: string) => string | undefined }
    ];
    expect(query.valueFor('orderId')).toBe('4711');
    expect(() => query.valueFor('key')).toThrow('is the secret "key"');
  });

  it('keeps the reply when the send is cancelled while a database is asked', async () => {
    const { send, cancel, engine, runQuery, onAsking } = runner();
    const reply = { kind: 'reply', reply: { replyId: 'r', status: 201, checks: [] } };
    engine.call.mockResolvedValue(reply as never);
    runQuery.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
    );
    const check = (id: string): HttpCheck => ({
      id,
      kind: 'database',
      connectionId: 'db',
      query: { text: 'SELECT 1' },
      measure: 'first-value',
      operator: 'equals',
      expected: '1'
    });
    const sent = send(sending('{{baseUrl}}', { checks: [check('c'), check('d')] }));
    await vi.waitFor(() => expect(runQuery).toHaveBeenCalledOnce());
    expect(onAsking).toHaveBeenCalledExactlyOnceWith({ sendId: 'a', status: 201 });
    cancel('a');
    const problem = expect.stringContaining('cancelled');
    expect(await sent).toMatchObject({
      kind: 'reply',
      reply: {
        checks: [
          { id: 'c', isPassed: false, problem },
          { id: 'd', isPassed: false, problem }
        ]
      }
    });
    expect(runQuery).toHaveBeenCalledOnce();
    expect(engine.discard).not.toHaveBeenCalled();
  });

  it('asks no database for a request nobody watches', async () => {
    const { sendUnattended, engine, runQuery } = runner();
    const reply = { kind: 'reply', reply: { replyId: 'r', status: 200 } };
    engine.call.mockResolvedValue(reply as never);
    const check = {
      id: 'c',
      kind: 'database' as const,
      connectionId: 'db',
      query: { text: 'SELECT 1' },
      measure: 'first-value' as const,
      operator: 'equals' as const,
      expected: '1'
    };
    const { signal } = new AbortController();
    await sendUnattended(sending('{{baseUrl}}', { checks: [check] }), {
      signal,
      approve: async () => true
    });
    expect(engine.call).toHaveBeenCalled();
    expect(runQuery).not.toHaveBeenCalled();
  });

  it('asks where a download goes once nothing is wrong, and sends nothing without an answer', async () => {
    const { send, cancel, engine, recordEnd } = runner();
    const chooseFile = vi.fn(async (): Promise<string | undefined> => undefined);
    expect(await send(sending('{{nowhere}}'), chooseFile)).toMatchObject({ kind: 'problems' });
    expect(chooseFile).not.toHaveBeenCalled();
    expect(await send(sending('{{baseUrl}}'), chooseFile)).toEqual({ kind: 'cancelled' });
    const chosen = Promise.withResolvers<string>();
    const outcome = send(sending('{{baseUrl}}'), () => chosen.promise);
    cancel('a');
    chosen.resolve('/home/me/a.zip');
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(engine.call).not.toHaveBeenCalled();
    expect(recordEnd).not.toHaveBeenCalled();

    await send(sending('{{baseUrl}}'), async () => '/home/me/a.zip');
    expect(engine.call).toHaveBeenCalledWith('send', {
      sendId: expect.any(String),
      request: expect.objectContaining({ downloadTo: '/home/me/a.zip' })
    });
    expect(recordEnd).toHaveBeenCalledWith({ kind: 'cancelled' });
  });

  it.each([
    [undefined, 200 * 1024 ** 2],
    [50 * 1024 ** 2, 50 * 1024 ** 2],
    [1e15, 1024 ** 3],
    [-1, 1024 ** 2]
  ])('keeps a limit of %s bytes within bounds', async (maxBodyBytes, expected) => {
    const { send, engine } = runner();
    await send({ ...sending('{{baseUrl}}'), maxBodyBytes });
    expect(engine.call).toHaveBeenCalledWith('send', {
      sendId: expect.any(String),
      request: expect.objectContaining({ maxBodyBytes: expected })
    });
  });

  it('takes an answer once, and only to a question that was asked', async () => {
    const { send, answer, engine, allowOrigin } = runner();
    await expect(answer({ sendId: 'a', isAllowed: true })).rejects.toThrow('ended');
    for (const [canRemember, isAllowed] of [
      [true, false],
      [false, true]
    ]) {
      const ask = { origin: 'https://other.example', secrets: ['key'], canRemember };
      engine.call.mockResolvedValueOnce({ kind: 'ask', ask } as never);
      await send(sending('https://other.example'));
      await answer({ sendId: 'a', isAllowed, shouldRemember: true });
    }
    expect(allowOrigin).not.toHaveBeenCalled();
    await expect(answer({ sendId: 'a', isAllowed: true })).rejects.toThrow('ended');
  });

  it('drops what arrives after a cancel, and the question with it', async () => {
    const { send, answer, cancel, engine } = runner();
    const ask = { origin: 'https://other.example', secrets: ['key'], canRemember: true };
    for (const outcome of [
      { kind: 'ask', ask },
      { kind: 'reply', reply: { replyId: 'late' } }
    ]) {
      const arrives = Promise.withResolvers<never>();
      engine.call.mockReturnValueOnce(arrives.promise);
      const sent = send(sending('https://other.example'));
      await vi.waitFor(() => expect(engine.call).toHaveBeenCalled());
      cancel('a');
      arrives.resolve(outcome as never);
      expect(await sent).toEqual({ kind: 'cancelled' });
      engine.call.mockClear();
    }
    expect(engine.discard).toHaveBeenCalledWith(['late']);
    await expect(answer({ sendId: 'a', isAllowed: true })).rejects.toThrow('ended');
  });

  it('remembers an origin only once the answer was taken, and keeps the reply if it cannot', async () => {
    const { send, answer, engine, allowOrigin } = runner();
    const ask = { origin: 'https://other.example', secrets: ['key'], canRemember: true };
    const yes = { sendId: 'a', isAllowed: true, shouldRemember: true };
    engine.call.mockResolvedValueOnce({ kind: 'ask', ask } as never);
    await send(sending('https://other.example'));
    engine.call.mockRejectedValueOnce(new Error('This request has ended.'));
    await expect(answer(yes)).rejects.toThrow('ended');
    expect(allowOrigin).not.toHaveBeenCalled();

    engine.call.mockResolvedValueOnce({ kind: 'ask', ask } as never);
    await send(sending('https://other.example'));
    engine.call.mockResolvedValueOnce({ kind: 'reply', reply: { replyId: 'r' } } as never);
    allowOrigin.mockRejectedValueOnce(new Error('locked'));
    expect(await answer(yes)).toMatchObject({ kind: 'reply' });
    expect(allowOrigin).toHaveBeenCalledWith('e1', 'https://other.example');
  });

  it('says that a problem with a key in the address is one of the sign-in', async () => {
    const { send } = runner();
    const auth = { kind: 'api-key', placement: 'query', name: 'key', value: '{{typo}}' } as const;
    const url = 'https://api.example.com/{{other}}';
    const request = { method: 'GET', url, params: [], headers: [], auth };
    expect(await send(sending(url, { request }))).toMatchObject({
      kind: 'problems',
      problems: [
        { place: 'url', name: 'other' },
        { place: 'sign-in', name: 'typo' }
      ]
    });
  });

  it('sends a file only for the request it was picked for', async () => {
    const { send, engine } = runner();
    const withFile = (requestId: string | undefined, path: string) =>
      send(
        sending('', {
          requestId,
          request: {
            method: 'POST',
            url: 'https://api.example.com',
            params: [],
            headers: [],
            body: { kind: 'multipart', parts: [{ kind: 'file', id: 'p', name: 'f', path }] }
          }
        })
      );
    for (const [requestId, path] of [
      ['r2', '/home/me/a.txt'],
      [undefined, '/home/me/a.txt'],
      ['r1', '/home/me/.ssh/id_ed25519'],
      ['r1', '']
    ] as const) {
      expect(await withFile(requestId, path)).toEqual({
        kind: 'problems',
        problems: [{ kind: 'file-not-picked', path, place: 'body' }]
      });
    }
    expect(engine.call).not.toHaveBeenCalled();
    await withFile('r1', '/home/me/a.txt');
    expect(engine.call).toHaveBeenCalledTimes(1);
  });

  it('refuses a content type that would add a header', async () => {
    const { preview } = runner();
    const contentTyped = (contentType: string) =>
      preview(
        sending('', {
          request: {
            method: 'POST',
            url: 'https://a.example',
            params: [],
            headers: [],
            body: { kind: 'text', text: 'x', contentType }
          }
        })
      );
    expect(await contentTyped('text/plain\r\nX-Bad: 1')).toEqual({
      ok: false,
      problems: [{ kind: 'invalid-header-value', place: 'body' }]
    });
    expect(await contentTyped('  ')).toMatchObject({
      headers: [{ name: 'Content-Type', value: 'text/plain; charset=utf-8' }]
    });
  });

  it('tests an environment with one request, and takes any answer as a yes', async () => {
    const { test, engine } = runner();
    const reply = { replyId: 'r', status: 404, statusText: 'Not Found', timings: { total: 12.4 } };
    engine.call.mockResolvedValueOnce({ kind: 'reply', reply } as never);
    expect(await test(environment(), [])).toEqual({
      success: true,
      latencyMs: 12,
      note: 'The server answered 404 Not Found.'
    });
    expect(engine.discard).toHaveBeenCalledWith(['r']);
    engine.call.mockResolvedValueOnce({ kind: 'failed', message: 'no', hops: [] } as never);
    expect(await test(environment(), [])).toEqual({ success: false, error: 'no' });
    expect(await test({ ...environment(), baseUrl: '' }, [])).toMatchObject({ success: false });
    expect(engine.call).toHaveBeenCalledTimes(2);
  });

  it('previews a request without its secrets', async () => {
    const { preview, engine } = runner();
    const request = {
      method: 'POST',
      url: 'https://other.example/{{path}}?k={{key}}',
      params: [],
      headers: [{ id: 'h', name: 'Authorization', value: 'typed in' }],
      body: { kind: 'json' as const, text: '{"k":"{{key}}"}' }
    };
    const shown = await preview(sending('', { request }));
    expect(shown).toEqual({
      ok: true,
      method: 'POST',
      url: 'https://other.example/items?k=••••',
      headers: [
        { name: 'Authorization', value: '••••' },
        { name: 'Content-Type', value: 'application/json' }
      ],
      body: '{"k":"••••"}',
      secretsToApprove: ['key'],
      captured: []
    });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('uses a captured value like a secret, and says where', async () => {
    const { preview, send, engine, captured } = runner();
    captured.keep('e1', [
      { name: 'session', value: 'tok-123' },
      { name: 'path', value: 'from-reply' },
      { name: 'key', value: 'not-the-secret' }
    ]);
    const url = 'https://other.example/{{path}}?k={{key}}&s={{session}}';
    expect(await preview(sending(url))).toMatchObject({
      url: 'https://other.example/••••?k=••••&s=••••',
      secretsToApprove: ['path', 'key', 'session'],
      captured: ['path', 'session']
    });
    await send(sending(url));
    const [[, { request }]] = engine.call.mock.calls as unknown as [
      [string, { request: EngineRequest }]
    ];
    expect(request.request.url.text).toBe(
      'https://other.example/from-reply?k=hidden-value&s=tok-123'
    );
    expect(request.secrets).toContainEqual({ name: 'session', value: 'tok-123' });
  });

  it('keeps captured values and gives the window only their names', async () => {
    const { send, engine, captured } = runner();
    const capture = { kind: 'body', id: 'c', variable: 'session', path: '$.t' } as const;
    engine.call.mockResolvedValueOnce({
      kind: 'reply',
      reply: { replyId: 'r', status: 200, captured: [{ id: 'c', variable: 'session' }] },
      capturedValues: [{ name: 'session', value: 'tok-123' }]
    } as never);
    const outcome = await send(sending('{{baseUrl}}', { captures: [capture], name: 'Log in' }));
    expect(JSON.stringify(outcome)).not.toContain('tok-123');
    expect(captured.reveal('e1', 'session')).toBe('tok-123');
    expect(captured.list('e1')).toEqual([
      { name: 'session', capturedAt: expect.any(Number), from: 'Log in' }
    ]);

    captured.remove('e1');
    captured.keep(
      'e1',
      Array.from({ length: 50 }, (_, index) => ({ name: `v${index}`, value: 'x' }))
    );
    engine.call.mockResolvedValueOnce({
      kind: 'reply',
      reply: { replyId: 'r', status: 200, captured: [{ id: 'c', variable: 'session' }] },
      capturedValues: [{ name: 'session', value: 'tok-123' }]
    } as never);
    expect(await send(sending('{{baseUrl}}', { captures: [capture] }))).toMatchObject({
      reply: { captured: [{ problem: expect.stringContaining('50 values at most') }] }
    });
    expect(captured.reveal('e1', 'session')).toBeUndefined();
  });

  it('says which of the values it asks about were captured', async () => {
    const { send, cancel, engine, captured } = runner();
    captured.keep('e1', [
      { name: 'session', value: 'tok-123' },
      { name: 'key', value: 'x-value' }
    ]);
    const ask = { origin: 'https://other.example', secrets: ['key', 'session'] };
    engine.call.mockResolvedValueOnce({ kind: 'ask', ask } as never);
    expect(await send(sending('https://other.example'))).toMatchObject({
      ask: { secrets: ['key', 'session'], captured: ['session'] }
    });
    cancel('a');
  });

  it('sends a request whose check cannot be filled in', async () => {
    const { send, engine } = runner();
    const check = { kind: 'status', id: 'k', operator: 'equals', expected: '{{typo}}' } as const;
    await send(sending('{{baseUrl}}', { checks: [check] }));
    expect(engine.call).toHaveBeenCalledWith('send', {
      sendId: expect.any(String),
      request: expect.objectContaining({
        checks: [{ id: 'k', check, problem: expect.stringContaining('typo') }]
      })
    });
  });

  it('previews what is wrong with a request, a file nobody picked included', async () => {
    const { preview } = runner();
    const request = {
      method: 'POST',
      url: '{{baseUrl}}/{{nowhere}}',
      params: [],
      headers: [],
      body: { kind: 'file' as const, path: '/home/me/a.txt' }
    };
    const problemsFor = async (requestId?: string) => {
      const shown = await preview(sending('', { request, requestId }));
      return shown.ok ? [] : shown.problems.map(({ kind }) => kind);
    };
    expect(await problemsFor()).toEqual(['unknown-variable', 'file-not-picked']);
    expect(await problemsFor('r1')).toEqual(['unknown-variable']);
  });
});

describe('a send with nobody to answer questions', () => {
  const { signal } = new AbortController();
  const ask = (origin: string, isRedirect: boolean, secrets: string[]) =>
    ({ kind: 'ask', ask: { origin, isRedirect, secrets, canRemember: true } }) as never;

  it('shows what leaves, and sends nothing without a yes', async () => {
    const { sendUnattended, engine } = runner();
    const approve = vi.fn(async () => false);
    const headers = [{ id: 'h', name: 'X-Key', value: '{{key}}' }];
    const request = { method: 'GET', url: '{{baseUrl}}/a', params: [], headers };
    expect(await sendUnattended(sending('', { request }), { signal, approve })).toEqual({
      kind: 'cancelled'
    });
    expect(approve).toHaveBeenCalledWith({
      method: 'GET',
      url: 'https://api.example.com/a',
      origin: 'https://api.example.com',
      headers: [{ name: 'X-Key', value: '••••' }],
      body: undefined,
      secrets: ['key'],
      goesToKnownOrigin: true
    });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('answers questions only as the user did: for that server and those secrets, and for no redirect', async () => {
    const { sendUnattended, engine, allowOrigin } = runner();
    const answers = async (origin: string, isRedirect: boolean, secrets = ['key']) => {
      engine.call.mockReset();
      engine.call.mockResolvedValueOnce(ask(origin, isRedirect, secrets));
      engine.call.mockResolvedValueOnce({ kind: 'cancelled' } as never);
      const url = 'https://other.test/?k={{key}}';
      await sendUnattended(sending(url), { signal, approve: async () => true });
      return (engine.call.mock.calls as unknown as [string, unknown][])[1][1];
    };
    expect(await answers('https://other.test', false)).toMatchObject({ isAllowed: true });
    expect(await answers('https://other.test', true)).toMatchObject({ isAllowed: false });
    expect(await answers('https://token.test', false)).toMatchObject({ isAllowed: false });
    expect(await answers('https://other.test', false, ['key', 'client'])).toMatchObject({
      isAllowed: false
    });
    expect(allowOrigin).not.toHaveBeenCalled();
  });

  it('stays out of the history when it is told to', async () => {
    const { sendUnattended, recordEnd } = runner();
    const options = { signal, approve: async () => true };
    await sendUnattended(sending('{{baseUrl}}'), { ...options, isRecorded: false });
    expect(recordEnd).not.toHaveBeenCalled();
    await sendUnattended(sending('{{baseUrl}}'), options);
    expect(recordEnd).toHaveBeenCalledTimes(1);
  });

  it('stays at the server the user approved', async () => {
    const { sendUnattended, send, engine } = runner();
    await sendUnattended(sending('{{baseUrl}}'), { signal, approve: async () => true });
    await send(sending('{{baseUrl}}'));
    const [first, second] = engine.call.mock.calls as unknown as [
      string,
      { request: { staysAtOrigin: boolean } }
    ][];
    expect(first[1].request.staysAtOrigin).toBe(true);
    expect(second[1].request.staysAtOrigin).toBe(false);
  });

  it('uses the cookies only at the servers the environment names', async () => {
    const { sendUnattended, engine } = runner();
    const approve = async () => true;
    await sendUnattended(sending('{{baseUrl}}'), { signal, approve });
    await sendUnattended(sending('https://other.test'), { signal, approve });
    const calls = engine.call.mock.calls as unknown as [
      string,
      { request: { cookieJarId?: string } }
    ][];
    expect(calls.map(([, { request }]) => request.cookieJarId !== undefined)).toEqual([
      true,
      false
    ]);
  });
});
