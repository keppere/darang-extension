import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpVariable } from '@ext/http/shared/collection.types';
import { parseEnvironment } from '@ext/http/shared/environment';
import type { HttpRunRequest, HttpRunStart } from '@ext/http/shared/run/run.types';
import { CapturedValues } from '../capturedValues';
import { closeServers, serve, startEngine } from '../engine/testing/engineHarness';
import { createExchange } from '../exchange';
import { createRequestRunner } from '../requestRunner';
import { runner as interpreter } from '../scripts/testing/runScript';
import { RunDesk } from './runDesk';

/** Runs against a server on this machine: everything between the desk and the socket is real. */

let harness: Awaited<ReturnType<typeof startEngine>>;
let folder: string;

beforeEach(async () => {
  harness = await startEngine();
  folder = await mkdtemp(join(tmpdir(), 'darang-run-'));
});
afterEach(async () => {
  closeServers();
  await harness.stop();
  await rm(folder, { recursive: true, force: true });
});

function deskFor(baseUrl: string, variables: { id: string; name: string; value: string }[] = []) {
  const parsed = parseEnvironment({
    baseUrl,
    variables,
    secrets: [{ id: 's', name: 'key', value: 'hidden-value' }]
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const { environment } = parsed;
  const engine = {
    call: harness.call,
    cancel: (sendId: string) => void harness.handle({ type: 'cancel', sendId }),
    discard: (replyIds: string[]) => void harness.handle({ type: 'discard', replyIds })
  };
  const captured = new CapturedValues(() => undefined);
  const history = { start: vi.fn() };
  const runner = createRequestRunner({
    onAsking() {},
    engine,
    liveSends: { open() {}, close() {} },
    captured,
    history,
    sendThroughEngine: createExchange({
      engine,
      captured,
      userAgent: 'Darang/test',
      rememberOrigin: async () => undefined
    }),
    signIns: { accessToken: async () => expect.fail('no token was expected') },
    openEnvironment: async () => environment,
    runQuery: async () => expect.fail('no query was expected'),
    scripts: {
      clientOf: () => ({ run: async input => interpreter(input) }),
      isAllowed: () => true
    },
    grantedFiles: { ofRequest: () => [], ofEnvironment: () => [] }
  });
  const desk = new RunDesk({
    sendInRun: runner.sendInRun,
    openEnvironment: async () => environment,
    discard: engine.discard,
    onChange: () => undefined,
    log: { error: () => undefined }
  });
  return { desk, history, captured, runner, environment };
}

const request = (
  name: string,
  url: string,
  more: Partial<HttpRunRequest> = {}
): HttpRunRequest => ({
  id: name,
  name,
  path: [],
  request: { method: 'GET', url, params: [], headers: [] },
  ...more
});
const start = (requests: HttpRunRequest[], iterations = 1): HttpRunStart => ({
  collectionId: 'c',
  name: 'API',
  environmentId: 'e',
  collectionVariables: [],
  requests,
  options: { iterations, pauseMs: 0, stopsAtFailure: false, failsOnErrorStatus: true }
});

it('passes a captured value on, takes the rows of a file, and keeps the reply that failed', async () => {
  const seen: (string | undefined)[] = [];
  const base = await serve((incoming, response) => {
    seen.push(`${incoming.url} ${incoming.headers.authorization ?? ''}`.trim());
    response.setHeader('Content-Type', 'application/json');
    if (incoming.url?.startsWith('/login')) {
      response.end(JSON.stringify({ token: `session-${incoming.url.at(-1)}` }));
    } else {
      response.end(JSON.stringify({ who: incoming.headers.authorization }));
    }
  });
  const { desk, history } = deskFor(base);
  const file = join(folder, 'users.csv');
  await writeFile(file, 'user\n1\n2\n');
  const data = await harness.call('read-data', { path: file });
  if (!data.ok) throw new Error(data.message);
  const runId = await desk.start(
    start([
      request('Log in', '{{baseUrl}}/login/{{user}}', {
        captures: [{ id: 'c', kind: 'body', path: '$.token', variable: 'session' }]
      }),
      request('Me', '{{baseUrl}}/me', {
        request: {
          method: 'GET',
          url: '{{baseUrl}}/me',
          params: [],
          headers: [],
          auth: { kind: 'bearer', token: '{{session}}' }
        },
        checks: [
          { id: 'k', kind: 'body', path: '$.who', operator: 'equals', expected: 'Bearer session-1' }
        ]
      })
    ]),
    data.data
  );
  const run = desk.get(runId);
  await vi.waitFor(() => expect(run?.isRunning).toBe(false), { timeout: 10_000 });
  expect(seen).toEqual(['/login/1', '/me Bearer session-1', '/login/2', '/me Bearer session-2']);
  const page = run?.read(0);
  expect(page?.totals).toMatchObject({ passed: 3, failed: 1 });
  expect(page?.entries[3].failure).toMatchObject({ kind: 'checks', hasReply: true });
  expect(JSON.stringify(page)).not.toContain('session-2');
  const reply = run?.replyOf(3);
  const body = await harness.call('read', {
    replyId: reply?.replyId ?? '',
    start: 0,
    length: 1000
  });
  expect(body.text).toBe('{"who":"Bearer ••••"}');
  expect(history.start).not.toHaveBeenCalled();
});

it('hangs up in the middle of a reply when it is cancelled', async () => {
  const hungUp = Promise.withResolvers<void>();
  const began = Promise.withResolvers<void>();
  const base = await serve((_incoming, response) => {
    response.on('close', () => hungUp.resolve());
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    response.write('the first half');
    began.resolve();
  });
  const { desk } = deskFor(base);
  const runId = await desk.start(start([request('Slow', '{{baseUrl}}')], 5), undefined);
  await began.promise;
  desk.get(runId)?.cancel();
  expect(desk.get(runId)?.read(0)).toMatchObject({ state: 'cancelled', entries: [] });
  await hungUp.promise;
});

it('asks once before a secret goes to another address', async () => {
  const elsewhere = await serve((_incoming, response) => response.end('ok'));
  const base = await serve((_incoming, response) => response.end('ok'));
  const { desk } = deskFor(base);
  const url = `${elsewhere}/?k={{key}}`;
  const runId = await desk.start(start([request('Out', url)], 3), undefined);
  const run = desk.get(runId);
  await vi.waitFor(() => expect(run?.read(0).ask).toBeDefined());
  expect(run?.read(0).ask).toMatchObject({ origin: elsewhere, secrets: ['key'] });
  run?.answer({ askId: 0, isAllowed: true });
  await vi.waitFor(() => expect(run?.isRunning).toBe(false), { timeout: 10_000 });
  expect(run?.read(0).totals).toMatchObject({ passed: 3, failed: 0 });
});

it('asks before a row that changes the host of the base URL moves a secret there', async () => {
  const seen: string[] = [];
  const other = await serve((incoming, response) => {
    seen.push(incoming.url ?? '');
    response.end('ok');
  });
  const base = await serve((_incoming, response) => response.end('ok'));
  const { desk } = deskFor('http://127.0.0.1:{{port}}', [
    { id: 'v', name: 'port', value: new URL(base).port }
  ]);
  const runId = await desk.start(start([request('Out', '{{baseUrl}}/?k={{key}}')]), {
    columns: ['port'],
    rows: [[new URL(other).port]]
  });
  const run = desk.get(runId);
  await vi.waitFor(() => expect(run?.read(0).ask).toMatchObject({ origin: other }));
  run?.answer({ askId: 0, isAllowed: false });
  await vi.waitFor(() => expect(run?.isRunning).toBe(false));
  expect(run?.read(0).totals).toMatchObject({ passed: 0, failed: 1 });
  expect(seen).toEqual([]);
});

describe('a request that is to capture a value and does not', () => {
  const captures: HttpRunRequest['captures'] = [
    { id: 'c', kind: 'body', path: '$.token', variable: 'session' }
  ];
  const login = (more: Partial<HttpRunRequest> = {}) =>
    request('Log in', '{{baseUrl}}/login/{{user}}', { captures, ...more });
  const work = (more: Partial<HttpRunRequest> = {}) =>
    request('Work', '{{baseUrl}}/work?as={{session}}', more);

  /** The users say what becomes of their login. */
  async function world(variables: HttpVariable[] = []) {
    const seen: string[] = [];
    const base = await serve((incoming, response) => {
      const url = incoming.url ?? '';
      seen.push(url);
      if (url.endsWith('/unreached')) {
        incoming.socket.destroy();
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      if (url.endsWith('/refused')) response.statusCode = 401;
      const user =
        url.endsWith('/once') && seen.length > 1 ? undefined : url.slice('/login/'.length);
      response.end(
        JSON.stringify(/^good|^once/.test(user ?? '') ? { token: `session-${user}` } : {})
      );
    });
    const { desk, captured, runner, environment } = deskFor(base, variables);
    const run = async (requests: HttpRunRequest[], users: string[] | undefined, more = {}) => {
      seen.length = 0;
      const runId = await desk.start(
        { ...start(requests), ...more },
        users && { columns: ['user'], rows: users.map(user => [user]) }
      );
      const running = desk.get(runId);
      await vi.waitFor(() => expect(running?.isRunning).toBe(false), { timeout: 10_000 });
      return (running?.read(0).entries ?? []).map(({ failure }) => JSON.stringify(failure) ?? '');
    };
    return { run, seen, captured, runner, environment };
  }

  it.each(['refused', 'empty', 'unreached'])(
    'leaves the request after it without one, never with that of the row before: %s',
    async outcome => {
      const { run, seen, captured } = await world([
        { id: 'v', name: 'session', value: 'of-the-environment' }
      ]);
      const failures = await run([login(), work()], ['good-1', outcome, 'good-3'], {
        collectionVariables: [{ id: 'w', name: 'session', value: 'of-the-collection' }]
      });
      expect(seen).toEqual([
        '/login/good-1',
        '/work?as=session-good-1',
        `/login/${outcome}`,
        '/login/good-3',
        '/work?as=session-good-3'
      ]);
      expect(failures[3]).toContain('{{session}} has no value.');
      expect(captured.reveal('e', 'session')).toBe('session-good-3');
    }
  );

  it('does so when it was not sent at all', async () => {
    const { run, seen } = await world();
    const broken = login({
      scripts: { before: { text: `if (variables.get('user') !== 'good-1') throw new Error('no')` } }
    });
    await run([broken, work()], ['good-1', 'good-2']);
    expect(seen).toEqual(['/login/good-1', '/work?as=session-good-1']);
    await run([request('Log in', '{{baseUrl}}/{{gone}}', { captures }), work()], ['good-1']);
    expect(seen).toEqual([]);
  });

  it('holds without a file, for each iteration', async () => {
    const { run, seen } = await world();
    const once = request('Log in', '{{baseUrl}}/login/once', { captures });
    await run([once, work()], undefined, { options: start([], 2).options });
    expect(seen).toEqual(['/login/once', '/work?as=session-once', '/login/once']);
  });

  it('sends nothing with the value of an earlier run, and offers it no more', async () => {
    const { run, seen, captured } = await world();
    await run([login(), work()], ['good-1']);
    expect(captured.reveal('e', 'session')).toBe('session-good-1');
    await run([login(), work()], ['refused']);
    expect(seen).toEqual(['/login/refused']);
    expect(captured.list('e')).toEqual([]);
  });

  it('may use what was captured before until then', async () => {
    const { run, seen, captured } = await world();
    captured.keep('e', [{ name: 'session', value: 'session-old' }]);
    const renew = request('Renew', '{{baseUrl}}/renew?of={{session}}', { captures });
    await run([work(), renew, work()], ['x']);
    expect(seen).toEqual(['/work?as=session-old', '/renew?of=session-old']);
  });

  it('is replaced by what a script sets then', async () => {
    const { run, seen } = await world();
    const scripts = { after: { text: `variables.set('session', 'from-a-script')` } };
    await run([login({ scripts }), work()], ['refused']);
    expect(seen).toEqual(['/login/refused', '/work?as=from-a-script']);
  });

  it('shows the old value to no script, and none writes it into the report', async () => {
    const { run, captured } = await world();
    captured.keep('e', [{ name: 'session', value: 'session-old' }]);
    const scripts = {
      after: { text: `check(String(variables.get('session')) + ' ' + request.url, false)` }
    };
    const renew = request('Renew', '{{baseUrl}}/renew?of={{session}}', { captures, scripts });
    const [failure] = await run([renew], ['x']);
    expect(failure).toContain('undefined');
    expect(failure).not.toContain('session-old');
  });

  it('says nothing about another environment', async () => {
    const { run, seen, captured } = await world();
    captured.keep('e', [{ name: 'session', value: 'session-old' }]);
    const elsewhere = { environment: { id: 'e2', name: 'Other' } };
    await run([login(elsewhere), work(), work(elsewhere)], ['refused']);
    expect(seen).toEqual(['/login/refused', '/work?as=session-old']);
  });

  it('leaves the value alone outside a run', async () => {
    const { runner, seen, captured } = await world();
    captured.keep('e', [{ name: 'session', value: 'session-old' }]);
    const send = (url: string) =>
      runner.send({
        sendId: url,
        environmentId: 'e',
        request: { method: 'GET', url, params: [], headers: [] },
        captures,
        collectionVariables: []
      });
    await send('{{baseUrl}}/login/refused');
    await send('{{baseUrl}}/work?as={{session}}');
    expect(seen).toEqual(['/login/refused', '/work?as=session-old']);
  });
});

it.each([
  [Buffer.from([0x61, 0x0a, 0xff, 0xfe]), 'not UTF-8'],
  [Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), '10 MB']
])('refuses a file it cannot use', async (bytes, message) => {
  const file = join(folder, 'bad.csv');
  await writeFile(file, bytes);
  const result = await harness
    .call('read-data', { path: file })
    .then(parsed => (parsed.ok ? '' : parsed.message))
    .catch((err: Error) => err.message);
  expect(result).toContain(message);
});
