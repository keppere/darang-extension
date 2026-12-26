import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseEnvironment, type HttpEnvironment } from '@ext/http/shared/environment';
import type { HttpRunStart } from '@ext/http/shared/run/run.types';
import type { FinalOutcome } from '../exchange';
import { RunDesk } from './runDesk';

function environment(): HttpEnvironment {
  const parsed = parseEnvironment({ baseUrl: 'https://a.test' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.environment;
}
const start = (more: Partial<HttpRunStart> = {}): HttpRunStart => ({
  collectionId: 'c',
  name: 'API',
  environmentId: 'e',
  environmentName: 'Dev',
  collectionVariables: [],
  requests: [
    {
      id: 'r',
      name: 'R',
      path: [],
      request: { method: 'GET', url: 'https://a.test', params: [], headers: [] }
    }
  ],
  options: { iterations: 1, pauseMs: 0, stopsAtFailure: false, failsOnErrorStatus: false },
  ...more
});
const failed: FinalOutcome = { kind: 'failed', message: 'No.', hops: [] };

function make(openEnvironment = async (_id: string) => environment()) {
  const sending = Promise.withResolvers<FinalOutcome>();
  const onChange = vi.fn();
  const sendInRun = vi.fn((..._sent: unknown[]) => sending.promise);
  const desk = new RunDesk({
    sendInRun,
    openEnvironment,
    discard: vi.fn(),
    onChange,
    log: { error: vi.fn() }
  });
  return { desk, sending, sendInRun, onChange };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('runs one run of a collection at a time', async () => {
  const { desk, sending } = make();
  const first = desk.start(start(), undefined);
  await expect(desk.start(start(), undefined)).rejects.toThrow('going on');
  const runId = await first;
  await expect(desk.start(start({ folderId: 'f' }), undefined)).rejects.toThrow('going on');
  await desk.start(start({ collectionId: 'other' }), undefined);
  expect(desk.find('c', 'f')).toEqual({ runId: undefined, runningId: runId });
  sending.resolve(failed);
  await vi.advanceTimersByTimeAsync(0);
  expect(desk.find('c', undefined)).toEqual({ runId, runningId: undefined });
  await desk.start(start(), undefined);
});

it('refuses a run that is too large, also one with rows', async () => {
  const { desk } = make();
  const options = { ...start().options, iterations: 10_001 };
  await expect(desk.start(start({ options }), undefined)).rejects.toThrow('10,000');
  await expect(desk.start(start(), { columns: ['a'], rows: [] })).rejects.toThrow('10,000');
});

it('can start again after its environment could not be opened', async () => {
  const open = vi
    .fn(async () => environment())
    .mockRejectedValueOnce(new Error('The key is locked.'));
  const { desk } = make(open);
  await expect(desk.start(start(), undefined)).rejects.toThrow('locked');
  await desk.start(start(), undefined);
});

it('says that there is news a few times a second, not with every request', async () => {
  const { desk, sending, onChange } = make();
  sending.resolve(failed);
  const options = { ...start().options, iterations: 500 };
  const runId = await desk.start(start({ options }), undefined);
  await vi.advanceTimersByTimeAsync(1000);
  expect(desk.get(runId)?.read(0).entries).toHaveLength(500);
  expect(onChange).toHaveBeenCalledTimes(1);
});

it('ends everything at once, also a run that was about to start', async () => {
  const opening = Promise.withResolvers<HttpEnvironment>();
  const open = vi.fn(async () => environment()).mockReturnValueOnce(opening.promise);
  const { desk, sendInRun, onChange } = make(open);
  const starting = desk.start(start(), undefined);
  const runId = await desk.start(start({ collectionId: 'other' }), undefined);
  desk.closeAll();
  opening.resolve(environment());
  await expect(starting).rejects.toThrow('stopped before it began');
  expect(desk.get(runId)).toBeUndefined();
  expect(onChange).toHaveBeenCalledWith(runId);
  expect(sendInRun).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('stops the runs of an environment that is deleted, and keeps their reports', async () => {
  const { desk } = make();
  const runId = await desk.start(start(), undefined);
  desk.stopEnvironment('another');
  expect(desk.get(runId)?.isRunning).toBe(true);
  desk.stopEnvironment('e');
  expect(desk.get(runId)?.read(0)).toMatchObject({
    state: 'cancelled',
    deletedEnvironment: 'Dev'
  });
});

it('does not start with an environment that was deleted meanwhile', async () => {
  const opened = Promise.withResolvers<HttpEnvironment>();
  const { desk, sendInRun } = make(() => opened.promise);
  const starting = desk.start(start(), undefined);
  desk.stopEnvironment('e');
  opened.resolve(environment());
  await expect(starting).rejects.toThrow('stopped');
  expect(sendInRun).not.toHaveBeenCalled();
});

it('keeps the last reports only', async () => {
  const { desk, sending } = make();
  sending.resolve(failed);
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) {
    ids.push(await desk.start(start(), undefined));
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(ids.map(id => desk.get(id) !== undefined)).toEqual([
    ...Array(3).fill(false),
    ...Array(5).fill(true)
  ]);
});

it('opens every environment of its requests, and stops when any of them is deleted', async () => {
  const openEnvironment = vi.fn(async (_id: string) => environment());
  const { desk, sendInRun } = make(openEnvironment);
  const [request] = start().requests;
  const other = { ...request, id: 's', environment: { id: 'f', name: 'Live' } };
  const runId = await desk.start(start({ requests: [other, request] }), undefined);
  expect(openEnvironment.mock.calls.flat().sort()).toEqual(['e', 'f']);
  await vi.advanceTimersByTimeAsync(0);
  expect(sendInRun).toHaveBeenCalledOnce();
  expect(sendInRun.mock.calls[0]).toMatchObject([{ requestId: 's' }, { opened: { id: 'f' } }]);
  desk.stopEnvironment('other');
  expect(desk.find('c', undefined).runningId).toBe(runId);
  desk.stopEnvironment('f');
  expect(desk.find('c', undefined).runningId).toBeUndefined();
  expect(desk.get(runId)?.read(0).deletedEnvironment).toBe('Live');
});
