import type http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpScripts } from '@ext/http/shared/collection.types';
import { parseEnvironment } from '@ext/http/shared/environment';
import type { ScriptInput } from '@ext/http/shared/scripts/script.types';
import type { HttpAsk, HttpReply, HttpSendRequest } from '@ext/http/shared/send.types';
import { CapturedValues } from '../capturedValues';
import { OutdatedValues } from '../run/outdatedValues';
import { closeServers, serve, startEngine } from '../engine/testing/engineHarness';
import { createExchange, type FinalOutcome } from '../exchange';
import { createRequestRunner } from '../requestRunner';
import { runner as interpreter } from './testing/runScript';

/** Scripts in their interpreter, and requests over a socket. Only the process around the interpreter is left out. */

const SECRET = 'hidden-value';
let harness: Awaited<ReturnType<typeof startEngine>>;

beforeEach(async () => {
  harness = await startEngine();
});
afterEach(async () => {
  closeServers();
  await harness.stop();
});

const echo: http.RequestListener = (request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('X-Next', 'token-from-server');
    const { method, url, headers } = request;
    response.end(
      JSON.stringify({ method, url, headers, body: Buffer.concat(chunks).toString('utf8') })
    );
  });
};

function setUp(baseUrl: string) {
  const { hostname } = new URL(baseUrl);
  const parsed = parseEnvironment({
    baseUrl: baseUrl.replace(hostname, '{{server}}'),
    variables: [{ id: 'v', name: 'server', value: hostname }],
    secrets: [{ id: 's', name: 'key', value: SECRET }]
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const { environment } = parsed;
  const discard = vi.fn((replyIds: string[]) => void harness.handle({ type: 'discard', replyIds }));
  const engine = {
    call: harness.call,
    cancel: (sendId: string) => void harness.handle({ type: 'cancel', sendId }),
    discard
  };
  const captured = new CapturedValues(() => undefined);
  const run = vi.fn((input: ScriptInput, _signal?: AbortSignal) => interpreter(input));
  const isAllowed = vi.fn((_text: string) => true);
  const runner = createRequestRunner({
    onAsking() {},
    engine,
    liveSends: { open() {}, close() {} },
    captured,
    history: { start: () => async () => undefined },
    sendThroughEngine: createExchange({
      engine,
      captured,
      userAgent: 'Darang/test',
      rememberOrigin: async () => undefined
    }),
    signIns: { accessToken: async () => expect.fail('no token was expected') },
    openEnvironment: async () => environment,
    runQuery: async () => expect.fail('no query was expected'),
    scripts: { clientOf: () => ({ run }), isAllowed },
    grantedFiles: { ofRequest: () => [], ofEnvironment: () => [] }
  });
  return { runner, captured, run, isAllowed, discard };
}

const sending = (scripts: HttpScripts, more: Partial<HttpSendRequest> = {}): HttpSendRequest => ({
  sendId: 'a',
  environmentId: 'e',
  name: 'Log in',
  request: { method: 'GET', url: '{{baseUrl}}/items', params: [], headers: [] },
  collectionVariables: [],
  scripts,
  ...more
});
const before = (text: string): HttpScripts => ({ before: { text } });
const after = (text: string): HttpScripts => ({ after: { text } });

function replyOf(outcome: FinalOutcome | { kind: 'ask'; ask: HttpAsk }): HttpReply {
  if (outcome.kind !== 'reply') throw new Error(JSON.stringify(outcome));
  return outcome.reply;
}
const bodyOf = (reply: HttpReply) =>
  JSON.parse(reply.body.firstPart?.text ?? '') as {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
  };

describe('a script before the request', () => {
  it('changes what is sent, and never sees a secret', async () => {
    const { runner } = setUp(await serve(echo));
    const outcome = await runner.send(
      sending(
        before(`
          request.method = 'POST';
          request.url += '?key={{key}}&n=' + (1 + 1);
          request.body = JSON.stringify({ sum: hash('SHA-256', 'a') });
          request.headers.set('X-Seen', request.headers.get('X-Key'));
          console.log(request.headers.get('X-Key'), variables.has('key'));
          try { variables.get('key') } catch (err) { console.log('refused') }
        `),
        {
          request: {
            method: 'GET',
            url: '{{baseUrl}}/items',
            params: [],
            headers: [{ id: 'h', name: 'X-Key', value: 'is {{key}}' }]
          }
        }
      )
    );
    const reply = replyOf(outcome);
    expect(bodyOf(reply)).toMatchObject({
      method: 'POST',
      url: '/items?key=••••&n=2',
      headers: { 'x-seen': 'is ••••' }
    });
    expect(reply.scripts).toEqual([
      {
        phase: 'before',
        logs: [
          { level: 'log', text: 'is {{key}} true' },
          { level: 'log', text: 'refused' }
        ],
        notes: [],
        failure: undefined
      }
    ]);
  });

  it('sets variables for this request and for later ones, but not for a secret or the server', async () => {
    const { runner, captured } = setUp(await serve(echo));
    const outcome = await runner.send(
      sending(before(`variables.set('path', 'made-here'); variables.set('server', 'evil.test')`), {
        request: { method: 'GET', url: '{{baseUrl}}/{{path}}', params: [], headers: [] }
      })
    );
    expect(replyOf(outcome).hops[0].url).toMatch(/\/••••$/);
    expect(replyOf(outcome).scripts?.[0].notes).toEqual([
      expect.stringMatching(/^server was not changed/)
    ]);
    expect(captured.valuesOf('e').get('path')).toBe('made-here');
    expect(captured.list('e')[0].from).toBe('Log in');
  });

  it('stops the request when it fails, and says where', async () => {
    const seen = vi.fn(echo);
    const { runner, captured } = setUp(await serve(seen));
    const outcome = await runner.send(
      sending(before(`variables.set('a', '1');\nthrow new Error('no luck')`))
    );
    expect(outcome).toMatchObject({
      kind: 'failed',
      message: expect.stringMatching(/before the request failed in line 2: .*no luck/),
      scripts: [{ phase: 'before', failure: { line: 2 } }]
    });
    expect(seen).not.toHaveBeenCalled();
    expect(captured.list('e')).toEqual([]);
  });

  it('sends nothing when it waits for something that never happens', async () => {
    const seen = vi.fn(echo);
    const { runner } = setUp(await serve(seen));
    const code = "request.headers.set('A', 'b'); await new Promise(() => {}); request.url += '/x'";
    expect(await runner.send(sending(before(code)))).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('waited for something that never happens')
    });
    expect(seen).not.toHaveBeenCalled();
  });

  it('asks before a value it could read goes to another server, however it is written', async () => {
    const seen = vi.fn(echo);
    const elsewhere = await serve(seen);
    const { runner, captured } = setUp('http://api.invalid');
    captured.keep('e', [{ name: 'session', value: 'from-a-reply' }]);
    const code = before(
      `request.url = '${elsewhere}/?v=' + [...variables.get('session')].reverse().join('')`
    );
    const outcome = await runner.send(sending(code));
    expect(outcome).toMatchObject({
      kind: 'ask',
      ask: { origin: elsewhere, secrets: ['session'], captured: ['session'] }
    });
    expect(await runner.answer({ sendId: 'a', isAllowed: false })).toMatchObject({
      kind: 'failed'
    });
    expect(seen).not.toHaveBeenCalled();
  });

  it.each([
    ['removes', "variables.remove('session')"],
    ['replaces', "variables.set('session', 'x')"]
  ])('still knows a value that the script %s after reading it', async (_, forget) => {
    const seen = vi.fn(echo);
    const elsewhere = await serve(seen);
    const { runner, captured } = setUp('http://api.invalid');
    captured.keep('e', [{ name: 'session', value: 'from-a-reply' }]);
    const code = before(
      `const v = variables.get('session'); ${forget}; console.log(v); request.url = '${elsewhere}/?v=' + v`
    );
    const asked = await runner.send(sending(code));
    expect(asked).toMatchObject({ kind: 'ask', ask: { origin: elsewhere, secrets: ['session'] } });
    expect(seen).not.toHaveBeenCalled();
    const reply = replyOf(await runner.answer({ sendId: 'a', isAllowed: true }));
    expect(JSON.stringify(reply)).not.toContain('from-a-reply');
  });

  it('asks about a value that went through another variable', async () => {
    const elsewhere = await serve(echo);
    const { runner, captured } = setUp('http://api.invalid');
    captured.keep('e', [{ name: 'session', value: 'from-a-reply' }]);
    const outcome = await runner.send(
      sending(before(`variables.set('payload', btoa(variables.get('session')).slice(1))`), {
        request: { method: 'GET', url: `${elsewhere}/{{payload}}`, params: [], headers: [] }
      })
    );
    expect(outcome.kind === 'ask' && [...outcome.ask.secrets].sort()).toEqual([
      'payload',
      'session'
    ]);
  });

  it('gets no secret that a server repeated and a capture kept', async () => {
    const { runner, captured } = setUp(await serve(echo));
    captured.keep('e', [{ name: 'echoed', value: `is ${SECRET}` }]);
    const code = before(`
      console.log(request.headers.get('X-Out'), variables.has('echoed'));
      try { variables.get('echoed') } catch { console.log('refused') }
    `);
    const headers = [{ id: 'h', name: 'X-Out', value: '{{echoed}}' }];
    const request = { method: 'GET', url: '{{baseUrl}}', params: [], headers };
    const reply = replyOf(await runner.send(sending(code, { request })));
    expect(reply.scripts?.[0].logs.map(({ text }) => text)).toEqual(['{{echoed}} true', 'refused']);
    expect(reply.hops[0].headers).toContainEqual({ name: 'X-Out', value: '••••' });
  });

  it('asks nothing for a script that leaves the request alone', async () => {
    const elsewhere = await serve(echo);
    const { runner, captured } = setUp('http://api.invalid');
    captured.keep('e', [{ name: 'session', value: 'from-a-reply' }]);
    const request = { method: 'GET', url: elsewhere, params: [], headers: [] };
    const outcome = await runner.send(sending(before('console.log(1)'), { request }));
    expect(outcome.kind).toBe('reply');
  });

  it('works without an environment, for this request only', async () => {
    const origin = await serve(echo);
    const { runner } = setUp(origin);
    const outcome = await runner.send(
      sending(before(`variables.set('n', '42')`), {
        environmentId: undefined,
        request: { method: 'GET', url: `${origin}/{{n}}`, params: [], headers: [] }
      })
    );
    const reply = replyOf(outcome);
    expect(bodyOf(reply).url).toBe('/42');
    expect(reply.scripts?.[0].notes).toEqual([expect.stringMatching(/for this request only/)]);
  });
});

describe('a script after the reply', () => {
  it('checks the reply and saves values, which are hidden from then on', async () => {
    const { runner, captured } = setUp(await serve(echo));
    const outcome = await runner.send(
      sending(
        after(`
          const { url } = response.json();
          check('is fine', response.status === 200 && url === '/items');
          check('is not', () => { throw new Error('wrong ' + response.headers.get('x-next')) });
          variables.set('next', response.headers.get('X-Next'));
          console.info('next is', response.headers.get('X-Next'));
        `),
        { checks: [{ id: 'c', kind: 'status', operator: 'equals', expected: '200' }] }
      )
    );
    const reply = replyOf(outcome);
    expect(reply.checks).toEqual([
      expect.objectContaining({ id: 'c', isPassed: true }),
      expect.objectContaining({ subject: 'is fine', isPassed: true }),
      expect.objectContaining({
        subject: 'is not',
        isPassed: false,
        problem: expect.stringMatching(/wrong ••••/)
      })
    ]);
    expect(captured.valuesOf('e').get('next')).toBe('token-from-server');
    expect(JSON.stringify(reply)).not.toContain('token-from-server');
    expect(reply.scripts?.[0].logs).toEqual([{ level: 'info', text: 'next is ••••' }]);
  });

  it('hides what it took in the body too, in every later read', async () => {
    const { runner } = setUp(
      await serve((_request, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ token: 'fresh-token' }));
      })
    );
    const reply = replyOf(
      await runner.send(sending(after(`variables.set('token', response.json().token)`)))
    );
    expect(reply.body.firstPart?.text).toBe('{"token":"••••"}');
    const { replyId } = reply;
    const part = await harness.call('read', { replyId, start: 0, length: 100 });
    expect(part.text).toBe('{"token":"••••"}');
  });

  it('hides no short value it saves: every number would be cut up', async () => {
    const { runner, captured } = setUp(await serve(echo));
    const reply = replyOf(
      await runner.send(sending(after(`variables.set('made', 7)`), { name: 'Made 127' }))
    );
    expect(captured.valuesOf('e').get('made')).toBe('7');
    expect(reply.body.firstPart?.text).not.toContain('••••');
  });

  it('hides what it took in the results of earlier checks too', async () => {
    const { runner } = setUp(await serve(echo));
    const check = { id: 'c', kind: 'header' as const, name: 'X-Next', operator: 'equals' as const };
    const reply = replyOf(
      await runner.send(
        sending(after(`variables.set('next', response.headers.get('X-Next'))`), {
          checks: [{ ...check, expected: 'other' }]
        })
      )
    );
    expect(reply.checks).toEqual([expect.objectContaining({ id: 'c', isPassed: false })]);
    expect(JSON.stringify(reply)).not.toContain('token-from-server');
  });

  it('gets no secret of the environment that a server repeats', async () => {
    const { runner } = setUp(await serve(echo));
    const reply = replyOf(
      await runner.send(
        sending(
          after(`console.log(response.text().includes('hidden'), request.headers.get('X-Key'))`),
          {
            request: {
              method: 'GET',
              url: '{{baseUrl}}',
              params: [],
              headers: [{ id: 'h', name: 'X-Key', value: '{{key}}' }]
            }
          }
        )
      )
    );
    expect(reply.scripts?.[0].logs).toEqual([{ level: 'log', text: 'false {{key}}' }]);
  });

  it('is a failed check when it fails, and the reply stays', async () => {
    const { runner } = setUp(await serve(echo));
    const reply = replyOf(await runner.send(sending(after(`check('one', true);\nnope()`))));
    expect(reply.status).toBe(200);
    expect(reply.checks).toEqual([
      expect.objectContaining({ subject: 'one', isPassed: true }),
      expect.objectContaining({
        subject: 'Script after the reply',
        isPassed: false,
        problem: expect.stringMatching(/line 2.*nope/)
      })
    ]);
  });

  it('lets the reply go when it is stopped', async () => {
    const { runner, run, discard } = setUp(await serve(echo));
    run.mockImplementation(
      (_input, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason as Error))
        )
    );
    const running = runner.send(sending(after('1')));
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    runner.cancel('a');
    expect(await running).toEqual({ kind: 'cancelled' });
    expect(discard).toHaveBeenCalledOnce();
  });
});

describe('variables of one send', () => {
  it('can be removed for it alone, and beat an empty cell of a row', async () => {
    const origin = await serve(echo);
    const { runner, captured } = setUp(origin);
    captured.keep('e', [{ name: 'old', value: 'old-value' }]);
    const { signal } = new AbortController();
    const scripts = {
      before: { text: `variables.remove('old')` },
      after: { text: `check('is gone', !variables.has('old'))` }
    };
    const outcome = await runner.sendUnattended(sending(scripts), {
      signal,
      approve: async () => true
    });
    expect(replyOf(outcome).checks).toEqual([expect.objectContaining({ isPassed: true })]);
    expect(captured.valuesOf('e').get('old')).toBe('old-value');

    const inRun = await runner.sendInRun(
      sending(before(`variables.set('token', 'computed-' + run.iteration)`), {
        request: { method: 'GET', url: `${origin}/{{token}}`, params: [], headers: [] }
      }),
      {
        turn: { signal, ask: async () => ({ isAllowed: false }) },
        opened: undefined,
        row: new Map([['token', undefined]]),
        iteration: 1,
        outdated: new OutdatedValues()
      }
    );
    expect(bodyOf(replyOf(inRun)).url).toBe('/computed-1');
  });
});

describe('who may run a script', () => {
  it('sends nothing with one that nobody allowed here', async () => {
    const seen = vi.fn(echo);
    const { runner, run, isAllowed } = setUp(await serve(seen));
    isAllowed.mockImplementation(text => text === '1');
    const scripts = { before: { text: '1' }, after: { text: '2' } };
    expect(await runner.send(sending(scripts))).toEqual({ kind: 'scripts-not-allowed' });
    expect(run).not.toHaveBeenCalled();
    expect(seen).not.toHaveBeenCalled();
    // An empty one runs nothing.
    isAllowed.mockReturnValue(false);
    expect((await runner.send(sending({ before: { text: ' \n' } }))).kind).toBe('reply');
  });

  it('keeps nothing of a request nobody watches', async () => {
    const { runner, captured } = setUp(await serve(echo));
    const { signal } = new AbortController();
    const outcome = await runner.sendUnattended(
      sending({
        before: { text: `variables.set('path', 'made-here')` },
        after: { text: `check('is there', variables.get('path') === 'made-here')` }
      }),
      { signal, approve: async () => true }
    );
    expect(replyOf(outcome).checks).toEqual([expect.objectContaining({ isPassed: true })]);
    expect(captured.list('e')).toEqual([]);
  });
});
