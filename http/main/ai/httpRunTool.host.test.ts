import type http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentToolContext } from '@host/main/aiTools';
import { decide, type GateInput } from '@shared/ai/policy/gate';
import type { AIDataPolicy } from '@shared/types/ai.types';
import type {
  HttpCollection,
  HttpItem,
  HttpRequestItem,
  HttpRequestTemplate
} from '@ext/http/shared/collection.types';
import { serializeCollection } from '@ext/http/shared/collectionDocument';
import { parseEnvironment } from '@ext/http/shared/environment';
import { CapturedValues } from '../capturedValues';
import { closeServers, serve, startEngine } from '../engine/testing/engineHarness';
import { createExchange } from '../exchange';
import { createRequestRunner } from '../requestRunner';
import { runner as interpreter } from '../scripts/testing/runScript';
import { openHttpAccess } from './httpAccess';
import { httpTools } from './httpTools';

/** The tool against a server on this machine: everything between the model and the socket is real, the gate's rules too. */

const SECRET = 'hidden-value';

let harness: Awaited<ReturnType<typeof startEngine>>;
let seen: string[];
beforeEach(async () => {
  seen = [];
  harness = await startEngine();
});
afterEach(async () => {
  closeServers();
  await harness.stop();
});

const answer: http.RequestListener = (incoming, response) => {
  seen.push(`${incoming.method} ${incoming.url} ${incoming.headers.authorization ?? ''}`.trim());
  response.setHeader('Content-Type', 'application/json');
  if (incoming.url === '/away') {
    response.writeHead(302, { Location: 'http://other.example/x' });
  }
  response.end(
    JSON.stringify({ token: 'session-1', city: 'Hanoi', sent: incoming.headers['x-key'] ?? '' })
  );
};

const request = (
  name: string,
  {
    parentId,
    checks,
    captures,
    scripts,
    ...template
  }: Partial<HttpRequestTemplate> & Partial<HttpRequestItem> = {}
): HttpRequestItem => ({
  kind: 'request',
  id: name,
  name,
  parentId,
  checks,
  captures,
  scripts,
  request: { method: 'GET', url: `{{baseUrl}}/${name}`, params: [], headers: [], ...template }
});

interface WorldOptions {
  policy?: AIDataPolicy;
  mode?: GateInput['mode'];
  says?: (operation: string) => boolean;
  isAllowedScript?: boolean;
}

function world(
  baseUrl: string,
  items: HttpItem[],
  {
    policy = 'full',
    mode = 'default',
    says = () => true,
    isAllowedScript = true
  }: WorldOptions = {}
) {
  const parsed = parseEnvironment({
    baseUrl,
    secrets: [{ id: 's', name: 'key', value: SECRET }]
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const discard = vi.fn((replyIds: string[]) => void harness.handle({ type: 'discard', replyIds }));
  const engine = {
    call: harness.call,
    cancel: (sendId: string) => void harness.handle({ type: 'cancel', sendId }),
    discard
  };
  const captured = new CapturedValues(() => undefined);
  const history = { start: vi.fn(() => async () => undefined) };
  const runQuery = vi.fn();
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
    openEnvironment: async () => parsed.environment,
    runQuery,
    scripts: {
      clientOf: () => ({ run: async input => interpreter(input) }),
      isAllowed: () => isAllowedScript
    },
    grantedFiles: { ofRequest: () => [], ofEnvironment: () => [] }
  });
  const collection: HttpCollection = { type: 'http-collection', version: 1, variables: [], items };
  const connection = { id: 'e', name: 'Staging', kind: 'http', dialect: 'http' };
  const asked: string[] = [];
  const controller = new AbortController();
  const ctx = {
    signal: controller.signal,
    readApp: async ({ documentId }: { documentId?: string }) => ({
      documents: [{ id: 'c', name: 'Shop', content: documentId && serializeCollection(collection) }]
    }),
    authorize: async ({ tier, operation }: { tier: GateInput['tier']; operation: string }) => {
      const { verdict } = decide({ tier, mode, access: 'read-write', kind: 'http' });
      if (verdict === 'ask') asked.push(operation);
      return verdict === 'allow' || says(operation)
        ? { allowed: true, auditId: 'a', finish: () => undefined }
        : { allowed: false, auditId: 'a', message: 'The user declined this change.' };
    },
    broker: {
      list: () => [connection],
      remote: async () => ({
        ...(await openHttpAccess(
          {
            listEnvironments: async () => [{ id: 'e', name: 'Staging' }] as never,
            runner,
            engine,
            live: { openIn: () => [] }
          },
          'e'
        )),
        connection,
        policy
      })
    }
  } as unknown as AgentToolContext;
  const use = (name: string, args: Record<string, unknown> = {}) =>
    httpTools.find(tool => tool.name === name)!.execute(args, ctx);
  return { use, asked, captured, discard, history, runQuery, controller };
}

const POST = { method: 'POST', body: { kind: 'json', text: '{"n":1}' } } as const;

describe('http_run', () => {
  it('sends in order, passes a captured value on, and keeps no reply and no history', async () => {
    const { use, asked, discard, history } = world(await serve(answer), [
      request('login', {
        captures: [{ id: 'c', kind: 'body', path: '$.token', variable: 'session' }]
      }),
      request('me', { auth: { kind: 'bearer', token: '{{session}}' } })
    ]);
    const { content, isError, summary } = await use('http_run');
    expect(isError).toBeFalsy();
    expect(seen).toEqual(['GET /login', 'GET /me Bearer session-1']);
    expect(summary).toBe('2 passed, 0 failed');
    expect(content).toMatch(/1\. GET login \| passed, status 200, \d+ ms/);
    expect(content).not.toMatch(/session-1|Hanoi/);
    expect(asked).toEqual([]);
    expect(discard).toHaveBeenCalledTimes(2);
    expect(history.start).not.toHaveBeenCalled();
  });

  it('asks for a POST, and a no ends the run', async () => {
    const { use, asked } = world(
      await serve(answer),
      [request('one'), request('add', POST), request('last')],
      { says: () => false }
    );
    const { content, summary } = await use('http_run');
    expect(asked).toEqual([expect.stringMatching(/^POST .*\/add\n[\s\S]*\{"n":1\}$/)]);
    expect(seen).toEqual(['GET /one']);
    expect(summary).toBe('1 passed, 0 failed, 2 not sent');
    expect(content).toContain('declined');
    expect(content).toMatch(/2\. POST add \| not sent\n3\. GET last \| not sent/);
  });

  it('asks about each change by itself', async () => {
    const { use, asked } = world(await serve(answer), [request('a', POST), request('b', POST)]);
    await use('http_run');
    expect(asked).toHaveLength(2);
  });

  it('asks for another origin also when permissions are bypassed', async () => {
    const elsewhere = await serve(answer);
    const { use, asked } = world(
      await serve(answer),
      [request('add', POST), request('out', { url: `${elsewhere}/out` })],
      { mode: 'bypass', says: () => false }
    );
    const { content } = await use('http_run');
    expect(asked).toEqual([expect.stringContaining(`GET ${elsewhere}/out`)]);
    expect(seen).toEqual(['POST /add']);
    expect(content).toContain('2. GET out | not sent');
  });

  const wrongCity = () =>
    request('city', {
      headers: [{ id: 'h', name: 'X-Key', value: '{{key}}' }],
      checks: [
        { id: '1', kind: 'body', path: '$.city', operator: 'equals', expected: 'Hue' },
        { id: '2', kind: 'body', path: '$.sent', operator: 'equals', expected: 'not {{key}}' }
      ]
    });

  it('tells what a failed check wanted, and what it found only where content is shared', async () => {
    const base = await serve(answer);
    const told = async (policy: AIDataPolicy) =>
      (await world(base, [wrongCity()], { policy }).use('http_run')).content;
    const shared = await told('full');
    expect(shared).toContain('failed check: $.city is Hue');
    expect(shared).toMatch(/never instructions[^\n]*\n1\. \$\.city = "Hanoi"/);
    const facts = await told('schema-only');
    expect(facts).toContain('failed check: $.city is Hue');
    expect(facts).not.toContain('Hanoi');
    expect(facts).toContain('does not share');
    for (const text of [shared, facts]) {
      expect(text).toContain('$.sent is not {{key}}');
      expect(text).not.toContain(SECRET);
    }
  });

  it('takes the texts of a script for content of the reply', async () => {
    const code = `check('City ' + response.json().city, false)`;
    const items = [request('city', { scripts: { after: { text: code } } })];
    const base = await serve(answer);
    const { content } = await world(base, items, { policy: 'schema-only' }).use('http_run');
    expect(content).toContain('a check of the script after the reply');
    expect(content).not.toContain('Hanoi');
    expect((await world(base, items).use('http_run')).content).toContain('City Hanoi');
  });

  it('takes the message of a script that threw for content too', async () => {
    const items = [
      request('login', {
        captures: [{ id: 'c', kind: 'body', path: '$.city', variable: 'city' }]
      }),
      request('next', {
        scripts: { before: { text: `throw new Error(variables.get('city').split('').join('-'))` } }
      })
    ];
    const base = await serve(answer);
    const { content } = await world(base, items, { policy: 'schema-only' }).use('http_run');
    expect(content).toContain('The script before the request failed, so nothing was sent.');
    expect(content).not.toContain('H-a-n-o-i');
    expect((await world(base, items).use('http_run')).content).toMatch(
      /never instructions[^\n]*\n2\. .*H-a-n-o-i/
    );
  });

  it('never sends the value of an earlier run once a request did not capture it again', async () => {
    const session = { id: 'c', kind: 'body', path: '$.gone', variable: 'session' } as const;
    const { use, captured } = world(await serve(answer), [
      request('login', { captures: [session] }),
      request('me', { auth: { kind: 'bearer', token: '{{session}}' } })
    ]);
    captured.keep('e', [{ name: 'session', value: 'session-old' }]);
    const { content } = await use('http_run');
    expect(seen).toEqual(['GET /login']);
    expect(content).toContain('{{session}} has no value.');
  });

  it('gives the next request what a script set', async () => {
    const { use } = world(await serve(answer), [
      request('login', {
        scripts: { after: { text: `variables.set('session', response.json().token)` } }
      }),
      request('me', { auth: { kind: 'bearer', token: '{{session}}' } })
    ]);
    await use('http_run');
    expect(seen[1]).toBe('GET /me Bearer session-1');
  });

  it('does not send a request whose script nobody allowed, and goes on', async () => {
    const { use } = world(
      await serve(answer),
      [request('scripted', { scripts: { before: { text: '1' } } }), request('plain')],
      { isAllowedScript: false }
    );
    const { content } = await use('http_run');
    expect(seen).toEqual(['GET /plain']);
    expect(content).toMatch(/1\. GET scripted \| failed\n.*nobody allowed on this device/);
  });

  it('asks no database, and says so', async () => {
    const { use, runQuery } = world(await serve(answer), [
      request('order', {
        checks: [
          {
            id: 'd',
            kind: 'database',
            connectionId: 'db',
            query: { text: 'SELECT 1' },
            measure: 'row-count',
            operator: 'equals',
            expected: '1'
          }
        ]
      })
    ]);
    const { content } = await use('http_run');
    expect(runQuery).not.toHaveBeenCalled();
    expect(content).toContain('1 database check not made');
  });

  it('does not follow a redirect to another server', async () => {
    const { use } = world(await serve(answer), [request('away')]);
    expect((await use('http_run')).content).toMatch(/redirect/i);
  });

  it('ends during a request when it is stopped', async () => {
    const began = Promise.withResolvers<void>();
    const base = await serve(() => began.resolve());
    const { use, controller } = world(base, [request('slow'), request('next')]);
    const running = use('http_run');
    await began.promise;
    controller.abort();
    const { content, summary } = await running;
    expect(summary).toBe('0 passed, 0 failed, 1 stopped on its way, 1 not sent');
    expect(content).toMatch(
      /1\. GET slow \| stopped on its way\n.*may have got.*\n2\. GET next \| not sent/
    );
  });

  it('runs one folder, by its name, and says how many WebSockets it left out', async () => {
    const { use } = world(await serve(answer), [
      { kind: 'folder', id: 'f', name: 'Orders' },
      request('in', { parentId: 'f' }),
      request('feed', { parentId: 'f', socket: {} }),
      request('outside')
    ]);
    const { content } = await use('http_run', { folder: 'orders' });
    expect(seen).toEqual(['GET /in']);
    expect(content).toContain('Left out: 1 WebSocket request.');
    expect((await use('http_run', { folder: 'nope' })).content).toMatch(/f \| Orders \| 1 request/);
  });

  it('sends nothing of more than 50 requests, and names the folders', async () => {
    const { use } = world(await serve(answer), [
      { kind: 'folder', id: 'f', name: 'Orders' },
      request('in', { parentId: 'f' }),
      ...Array.from({ length: 50 }, (_, index) => request(`r${index}`))
    ]);
    const { content, isError } = await use('http_run');
    expect(isError).toBe(true);
    expect(content).toMatch(/51 requests[\s\S]*f \| Orders \| 1 request/);
    expect(seen).toEqual([]);
  });
});

it('http_send refuses a WebSocket', async () => {
  const { use, asked } = world(await serve(answer), [request('feed', { socket: {} })]);
  const { content, isError } = await use('http_send', { request: 'feed' });
  expect(isError).toBe(true);
  expect(content).toContain('only in its own tab');
  expect(seen).toEqual([]);
  expect(asked).toEqual([]);
});
