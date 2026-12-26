import { expect, it } from 'vitest';
import type { HttpCheckResult, HttpHop, HttpReply } from '../send.types';
import { verdictOf } from './verdict';

const request = {
  method: 'GET',
  url: 'https://a.test/x?api_key=typed-key-123',
  params: [],
  headers: []
};
const hop = (url: string, total: number): HttpHop => ({
  method: 'GET',
  url,
  headers: [],
  droppedHeaders: [],
  timings: { total }
});
const reply = (more: Partial<HttpReply> = {}): { kind: 'reply'; reply: HttpReply } => ({
  kind: 'reply',
  reply: {
    replyId: 'r',
    status: 200,
    statusText: 'OK',
    httpVersion: '1.1',
    headers: [],
    hops: [hop(request.url, 10), hop('https://a.test/server-made', 5)],
    timings: { total: 5 },
    body: { size: 1, isText: true },
    ...more
  }
});
const check = (id: string, isPassed: boolean): HttpCheckResult => ({
  id,
  subject: 'Status',
  isPassed
});
const verdict = (outcome: Parameters<typeof verdictOf>[0], failsOnErrorStatus = false) =>
  verdictOf(outcome, { request, failsOnErrorStatus });

it('passes a reply, with the time of its redirects', () => {
  expect(verdict(reply())).toMatchObject({ status: 200, timeMs: 15, failure: undefined });
});

it('goes by the checks where there are some, and by the status only when told to', () => {
  expect(verdict(reply({ status: 500 })).failure).toBeUndefined();
  expect(verdict(reply({ status: 500 }), true).failure).toMatchObject({ kind: 'status' });
  expect(verdict(reply({ status: 399 }), true).failure).toBeUndefined();
  expect(verdict(reply({ status: 404, checks: [check('a', true)] }), true).failure).toBeUndefined();
  expect(verdict(reply({ checks: [check('a', true), check('b', false)] }))).toMatchObject({
    checksPassed: 1,
    checksFailed: 1,
    failure: { kind: 'checks', checks: [{ id: 'b' }] }
  });
});

it('fails what was not answered, or not to its end', () => {
  const problem = { kind: 'unknown-variable', name: 'id', place: 'url' } as const;
  expect(verdict({ kind: 'problems', problems: [problem, problem] }).failure).toEqual({
    kind: 'no-reply',
    message: 'Nothing was sent. {{id}} has no value.',
    url: undefined
  });
  expect(verdict({ kind: 'failed', message: 'No.', hops: [] }).failure?.message).toBe('No.');
  const body = {
    size: 1,
    isText: true,
    problem: { kind: 'incomplete' as const, message: 'It broke off.' }
  };
  expect(verdict(reply({ body })).failure).toMatchObject({
    kind: 'no-reply',
    message: 'It broke off.'
  });
});

it('shows the address that was asked for, without a key that was typed into it', () => {
  const { failure } = verdict({ kind: 'failed', message: 'x', hops: reply().reply.hops });
  expect(failure?.url).toBe('https://a.test/x?api_key=••••');
});

it('notes values that were not saved', () => {
  const captured = [
    { id: '1', variable: 'a' },
    { id: '2', variable: 'b', problem: 'The path finds nothing.' }
  ];
  expect(verdict(reply({ captured })).notes).toEqual(['b was not saved: The path finds nothing.']);
});
