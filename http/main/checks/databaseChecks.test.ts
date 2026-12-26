import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseCheck, HttpCheck } from '@ext/http/shared/collection.types';
import { createVariableScope } from '@ext/http/shared/variables';
import type { FinalOutcome } from '../exchange';
import {
  MAX_DATABASE_CHECKS,
  runDatabaseChecks,
  withDatabaseChecks,
  type DatabaseCheckInput,
  type RunReadOnlyQuery
} from './databaseChecks';

const check = (more: Partial<DatabaseCheck> = {}): DatabaseCheck => ({
  id: 'c',
  kind: 'database',
  connectionId: 'db',
  database: 'shop',
  query: { text: 'SELECT status FROM orders WHERE id = :orderId' },
  measure: 'first-value',
  operator: 'equals',
  expected: '{{wanted}}',
  ...more
});

const secrets = [{ name: 'apiKey', value: 'hidden-value' }];
const input = (more: Partial<DatabaseCheckInput> = {}): DatabaseCheckInput => ({
  scope: createVariableScope({
    captured: new Map([
      ['orderId', '4711'],
      ['apiToken', 'captured-token']
    ]),
    environment: { baseUrl: '', variables: [], secrets: [{ id: 's', ...secrets[0] }] },
    collection: {
      variables: [
        { id: '1', name: 'wanted', value: 'paid' },
        { id: '2', name: 'alias', value: 'x{{apiKey}}' }
      ]
    }
  }),
  secretNames: new Set(['apiKey']),
  secrets: [...secrets, { name: 'apiToken', value: 'captured-token' }],
  signal: new AbortController().signal,
  ...more
});

const answers = (...values: unknown[]) => {
  let index = 0;
  return vi.fn<RunReadOnlyQuery>(async ({ sql, valueFor }) => {
    for (const [, name] of sql.matchAll(/:(\w+)/g)) valueFor?.(name);
    const value = values[Math.min(index++, values.length - 1)];
    return { columns: ['status'], types: ['text'], rows: [[value]], isCut: false };
  });
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('runDatabaseChecks', () => {
  it('binds the variables a query names, and compares what it finds', async () => {
    const runQuery = answers('paid');
    expect(await runDatabaseChecks([check()], input(), runQuery)).toEqual([
      {
        id: 'c',
        subject: 'Value in the database',
        demand: 'is paid',
        isPassed: true,
        actual: 'paid'
      }
    ]);
    const [query] = runQuery.mock.calls[0];
    expect(query).toMatchObject({ connectionId: 'db', database: 'shop', sql: check().query.text });
    expect(query.valueFor?.('orderId')).toBe('4711');
  });

  it('sends no secret of the environment to a database, not through another variable either', async () => {
    for (const name of ['apiKey', 'alias']) {
      const [result] = await runDatabaseChecks(
        [check({ query: { text: `SELECT :${name}` } })],
        input(),
        answers('paid')
      );
      expect(result).toMatchObject({ isPassed: false });
      expect(result.problem).toMatch(/is the secret "apiKey"/);
    }
  });

  it('shows no secret in what came, nor in what went wrong', async () => {
    const [found] = await runDatabaseChecks([check()], input(), answers('is captured-token'));
    expect(found.actual).toBe('is ••••');
    const failing = async () => Promise.reject(new Error('no "captured-token" here'));
    const [failed] = await runDatabaseChecks([check()], input(), failing);
    expect(failed.problem).toBe('no "••••" here');
  });

  it('asks nothing for a check that cannot be made, and says why', async () => {
    const runQuery = answers('paid');
    const results = await runDatabaseChecks(
      [
        check({ connectionId: '' }),
        check({ query: { text: ' ' } }),
        check({ query: { text: "SELECT '{{orderId}}'" } }),
        check({ expected: '{{nowhere}}' })
      ],
      input(),
      runQuery
    );
    expect(runQuery).not.toHaveBeenCalled();
    expect(results.map(({ problem }) => problem)).toEqual([
      'Choose a connection.',
      'Enter a query.',
      expect.stringMatching(/^Write :orderId for the variable orderId/),
      expect.stringMatching(/nowhere/)
    ]);
  });

  it('asks a limited number of times, and says once that there are more', async () => {
    const runQuery = answers('paid');
    const many = Array.from({ length: MAX_DATABASE_CHECKS + 5 }, () => check());
    const results = await runDatabaseChecks(many, input(), runQuery);
    expect(runQuery).toHaveBeenCalledTimes(MAX_DATABASE_CHECKS);
    expect(results).toHaveLength(MAX_DATABASE_CHECKS + 1);
    expect(results.at(-1)?.problem).toMatch(/at most/);
  });

  it('asks again until the answer is right, or the time is over', async () => {
    const late = answers('new', 'new', 'paid');
    const passing = runDatabaseChecks([check({ waitMs: 5000 })], input(), late);
    await vi.runAllTimersAsync();
    expect((await passing)[0]).toMatchObject({ isPassed: true, demand: 'is paid within 5 s' });
    expect(late).toHaveBeenCalledTimes(3);

    const never = answers('new');
    const start = Date.now();
    const failing = runDatabaseChecks([check({ waitMs: 5000 })], input(), never);
    await vi.runAllTimersAsync();
    expect((await failing)[0]).toMatchObject({ isPassed: false, actual: 'new' });
    expect(Date.now() - start).toBe(5000);

    const once = answers('new');
    await runDatabaseChecks([check()], input(), once);
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('stops asking when the request is stopped', async () => {
    const controller = new AbortController();
    const asked = runDatabaseChecks(
      [check({ waitMs: 60_000 })],
      input({ signal: controller.signal }),
      answers('new')
    );
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    expect(await asked).toMatchObject([
      { id: 'c', isPassed: false, problem: expect.stringContaining('cancelled') }
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('withDatabaseChecks', () => {
  const status: HttpCheck = { id: 's', kind: 'status', operator: 'equals', expected: '200' };
  const last: HttpCheck = { ...status, id: 'l' };
  const outcome = {
    kind: 'reply',
    reply: {
      replyId: 'r',
      checks: ['s', 'l', 'too-many'].map(id => ({ id, subject: 'Status', isPassed: true }))
    }
  } as unknown as FinalOutcome;

  it('puts the answers where the checks are', async () => {
    const checks = [status, check(), check({ id: 'off', enabled: false }), last];
    const result = await withDatabaseChecks(outcome, checks, input, {
      runQuery: answers('paid'),
      discard: () => expect.fail('the reply is wanted'),
      signal: new AbortController().signal
    });
    expect(result.kind === 'reply' && result.reply.checks?.map(({ id }) => id)).toEqual([
      's',
      'c',
      'l',
      'too-many'
    ]);
  });

  it('asks nothing when no reply came', async () => {
    const runQuery = answers('paid');
    const failed: FinalOutcome = { kind: 'failed', message: 'No answer', hops: [] };
    const deps = { signal: new AbortController().signal, runQuery, discard: vi.fn() };
    expect(await withDatabaseChecks(failed, [check()], input, deps)).toBe(failed);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it('gives the reply back when it is stopped', async () => {
    const discard = vi.fn();
    const signal = AbortSignal.abort();
    const runQuery = async () => Promise.reject(new Error('stopped'));
    await expect(
      withDatabaseChecks(outcome, [check()], input, { runQuery, discard, signal })
    ).rejects.toThrow();
    expect(discard).toHaveBeenCalledWith(['r']);
  });
});
