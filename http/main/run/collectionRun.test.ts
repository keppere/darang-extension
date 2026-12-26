import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '@ext/http/shared/environment';
import type { HttpRunOptions, HttpRunRequest, RunRows } from '@ext/http/shared/run/run.types';
import type { HttpAsk, HttpReply } from '@ext/http/shared/send.types';
import type { FinalOutcome } from '../exchange';
import type { SendInRun } from '../requestRunner';
import { CollectionRun, MAX_DETAIL_CHARS, MAX_KEPT_REPLIES } from './collectionRun';

const request = (id: string): HttpRunRequest => ({
  id,
  name: id,
  path: [],
  request: { method: 'get', url: `https://a.test/${id}`, params: [], headers: [] }
});

let nextReply = 0;
const reply = (status = 200, more: Partial<HttpReply> = {}): FinalOutcome => ({
  kind: 'reply',
  reply: {
    replyId: `reply-${nextReply++}`,
    status,
    statusText: '',
    httpVersion: '1.1',
    headers: [],
    hops: [],
    timings: { total: 1 },
    body: { size: 4, isText: true, firstPart: { text: 'body', start: 0, end: 4 } },
    ...more
  }
});

type Send = (id: string, options: SendInRun) => Promise<FinalOutcome>;

function make(
  send: Send,
  {
    options,
    rows,
    ids = ['a', 'b']
  }: { options?: Partial<HttpRunOptions>; rows?: RunRows; ids?: string[] } = {}
) {
  const discard = vi.fn();
  const parsed = parseEnvironment({ baseUrl: 'https://a.test' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const run = new CollectionRun(
    {
      start: {
        collectionId: 'c',
        name: 'API',
        environmentId: 'e',
        collectionVariables: [],
        requests: ids.map(request),
        options: {
          iterations: 1,
          pauseMs: 0,
          stopsAtFailure: false,
          failsOnErrorStatus: true,
          ...options
        }
      },
      opened: new Map([['e', { id: 'e', environment: parsed.environment }]]),
      rows
    },
    {
      sendInRun: ({ requestId = '' }, inRun) => send(requestId, inRun),
      discard,
      onChange: () => undefined,
      log: { error: vi.fn() }
    }
  );
  return { run, discard };
}

afterEach(() => {
  vi.useRealTimers();
});

const ask: HttpAsk = {
  origin: 'https://b.test',
  secrets: ['key'],
  sendsFiles: false,
  isRedirect: false,
  canRemember: true
};

describe('CollectionRun', () => {
  it('sends the requests of each iteration in order, with the row of that iteration', async () => {
    const iterations: (number | undefined)[] = [];
    const sent: unknown[] = [];
    const { run, discard } = make(
      async (id, { row, iteration }) => {
        iterations.push(iteration);
        sent.push([id, row?.get('n'), row?.has('m')]);
        return reply();
      },
      {
        rows: {
          columns: ['n', 'm'],
          rows: [
            ['1', undefined],
            ['2', 'x']
          ]
        }
      }
    );
    await run.run();
    expect(iterations[0]).toBe(1);
    expect(iterations.at(-1)).toBe(2);
    expect(sent).toEqual([
      ['a', '1', true],
      ['b', '1', true],
      ['a', '2', true],
      ['b', '2', true]
    ]);
    const page = run.read(0);
    expect(page).toMatchObject({ state: 'finished', totals: { planned: 4, passed: 4, failed: 0 } });
    expect(page.entries.map(({ iteration, request: at }) => [iteration, at])).toEqual([
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1]
    ]);
    // Nothing of a reply that passed is kept.
    expect(discard).toHaveBeenCalledTimes(4);
  });

  it('goes on after a failure, or stops at the first one', async () => {
    const send: Send = async id => {
      if (id === 'a') throw new Error('The process ended.');
      return reply();
    };
    const going = make(send).run;
    await going.run();
    expect(going.read(0)).toMatchObject({
      state: 'finished',
      totals: { passed: 1, failed: 1 },
      entries: [{ failure: { kind: 'no-reply', message: 'The process ended.' } }, {}]
    });
    const stopping = make(send, { options: { stopsAtFailure: true } }).run;
    await stopping.run();
    expect(stopping.read(0)).toMatchObject({ state: 'stopped', totals: { passed: 0, failed: 1 } });
  });

  it('keeps the replies of the first failures, without the start of their bodies', async () => {
    const { run, discard } = make(async () => reply(500), {
      options: { iterations: MAX_KEPT_REPLIES + 5 },
      ids: ['a']
    });
    await run.run();
    const { entries } = run.read(0);
    expect(entries.filter(({ failure }) => failure?.hasReply)).toHaveLength(MAX_KEPT_REPLIES);
    expect(run.replyOf(0)).toMatchObject({ status: 500, body: { firstPart: undefined } });
    expect(run.replyOf(MAX_KEPT_REPLIES)).toBeUndefined();
    expect(discard).toHaveBeenCalledTimes(5);
    run.close();
    expect(discard.mock.lastCall?.[0]).toHaveLength(MAX_KEPT_REPLIES);
    expect(run.replyOf(0)).toBeUndefined();
  });

  it('stops at once during a request, and lets go of what still comes', async () => {
    const late = Promise.withResolvers<FinalOutcome>();
    const { run, discard } = make(() => late.promise);
    const done = run.run();
    run.cancel();
    expect(run.read(0)).toMatchObject({ state: 'cancelled', entries: [] });
    await done;
    const outcome = reply();
    late.resolve(outcome);
    await vi.waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    expect(run.read(0).entries).toEqual([]);
  });

  it('pauses between requests, and stops at once in a pause', async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => reply());
    const { run } = make(send, { options: { pauseMs: 60_000 } });
    const done = run.run();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(2);
    await done;

    const other = make(send, { options: { pauseMs: 60_000 } }).run;
    const ended = other.run();
    await vi.advanceTimersByTimeAsync(10);
    other.cancel();
    await ended;
    expect(send).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('asks about an address once, and takes no answer to another question', async () => {
    const answers: boolean[] = [];
    const { run } = make(
      async (_id, { turn }) => {
        answers.push((await turn.ask(ask)).isAllowed);
        return reply();
      },
      { options: { iterations: 3 } }
    );
    const done = run.run();
    await vi.waitFor(() => expect(run.read(0).ask).toMatchObject({ askId: 0, ...ask }));
    run.answer({ askId: 7, isAllowed: false });
    run.answer({ askId: 0, isAllowed: true });
    await done;
    expect(answers).toEqual(Array(6).fill(true));
    expect(run.read(0).ask).toBeUndefined();
  });

  it('takes no answer for a no, and does not ask again', async () => {
    vi.useFakeTimers();
    const answers: boolean[] = [];
    const { run } = make(async (_id, { turn }) => {
      answers.push((await turn.ask(ask)).isAllowed);
      return reply();
    });
    const done = run.run();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await done;
    expect(answers).toEqual([false, false]);
  });

  it('knows an address the user allowed for good, for every secret', async () => {
    const allowed: string[][] = [];
    const { run } = make(async (_id, { turn, opened }) => {
      allowed.push(opened?.environment.allowedOrigins ?? []);
      if (allowed.length === 1) await turn.ask(ask);
      return reply();
    });
    const done = run.run();
    await vi.waitFor(() => expect(run.read(0).ask).toBeDefined());
    run.answer({ askId: 0, isAllowed: true, shouldRemember: true });
    await done;
    expect(allowed).toEqual([[], ['https://b.test']]);
  });

  it('drops notes once there are too many, also of requests that passed', async () => {
    const problem = 'x'.repeat(900);
    const captured = Array.from({ length: 200 }, (_, i) => ({ variable: `v${i}`, problem }));
    const { run } = make(async () => reply(200, { captured } as Partial<HttpReply>), {
      options: { iterations: 100 }
    });
    await run.run();
    const { entries } = run.read(0);
    expect(entries[0].notes).toHaveLength(200);
    expect(entries.at(-1)).toMatchObject({ status: 200, notes: undefined });
    const kept = entries.reduce((sum, { notes = [] }) => sum + notes.join('').length, 0);
    expect(kept).toBeLessThan(MAX_DETAIL_CHARS);
  });

  it('is read a part at a time', async () => {
    const { run } = make(async () => reply(), { options: { iterations: 1500 } });
    await run.run();
    const first = run.read(0);
    expect(first).toMatchObject({ hasMore: true, info: { name: 'API', iterations: 1500 } });
    const second = run.read(first.entries.length);
    expect(second.hasMore).toBe(false);
    expect(second.info).toBeUndefined();
    expect(first.entries.length + second.entries.length).toBe(3000);
  });
});

it('asks about an address once for each environment', async () => {
  const parsed = parseEnvironment({ baseUrl: 'https://a.test' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const { environment } = parsed;
  const base = request('a');
  const run = new CollectionRun(
    {
      start: {
        collectionId: 'c',
        name: 'API',
        environmentId: 'e',
        environmentName: 'Staging',
        collectionVariables: [],
        requests: [
          base,
          { ...base, id: 'b' },
          { ...base, id: 'x', environment: { id: 'f', name: 'Live' } }
        ],
        options: { iterations: 1, pauseMs: 0, stopsAtFailure: false, failsOnErrorStatus: true }
      },
      opened: new Map([
        ['e', { id: 'e', environment }],
        ['f', { id: 'f', environment }]
      ]),
      rows: undefined
    },
    {
      sendInRun: async (_request, { turn }) => {
        await turn.ask(ask);
        return reply();
      },
      discard: vi.fn(),
      onChange: () => undefined,
      log: { error: vi.fn() }
    }
  );
  const done = run.run();
  await vi.waitFor(() => expect(run.read(0).ask).toMatchObject({ askId: 0 }));
  expect(run.read(0).ask?.environmentName).toBeUndefined();
  run.answer({ askId: 0, isAllowed: true });
  await vi.waitFor(() => expect(run.read(0).ask).toMatchObject({ askId: 1 }));
  expect(run.read(0).ask?.environmentName).toBe('Live');
  expect(run.read(0).entries).toHaveLength(2);
  run.answer({ askId: 1, isAllowed: true });
  await done;
  expect(run.read(0).info?.requests.map(({ environment: own }) => own?.name)).toEqual([
    undefined,
    undefined,
    'Live'
  ]);
});
