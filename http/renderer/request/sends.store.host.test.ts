// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpReply, HttpSendOutcome } from '@ext/http/shared/send.types';

const { httpApi } = vi.hoisted(() => ({
  httpApi: {
    send: vi.fn(),
    answer: vi.fn(),
    cancel: vi.fn(),
    discard: vi.fn(),
    preview: vi.fn(),
    checkScripts: vi.fn(),
    allowScripts: vi.fn()
  }
}));
vi.mock('../http.api', () => ({ httpApi }));
const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { confirm } }));

import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { useScriptReviews } from './scripts/scriptReview.store';
import { useEnvironmentsStore } from '../environments.store';
import {
  answerSend,
  cancelSend,
  dropSends,
  followAsking,
  moveSends,
  startSend,
  useRequestSend
} from './sends.store';

const ref = { collectionId: 'c1', requestId: 'r1' };
const request = {
  request: { method: 'GET', url: 'https://a.test', params: [], headers: [] },
  collectionVariables: []
};
const reply = (replyId: string): HttpSendOutcome => ({
  kind: 'reply',
  reply: { replyId } as HttpReply
});
const ask = { origin: 'https://b.test', secrets: [], sendsFiles: false, isRedirect: true };
const now = (of = ref) => renderHook(() => useRequestSend(of)).result.current;
const sentId = (): string => httpApi.send.mock.lastCall?.[0].sendId;

beforeEach(() => {
  dropSends('c1');
  for (const mock of Object.values(httpApi)) mock.mockReset().mockResolvedValue(undefined);
});

it('keeps the last reply until the next one, and then deletes its body', async () => {
  useEnvironmentsStore.setState({ environments: [{ id: 'e1' } as HttpEnvironmentSummary] });
  httpApi.send.mockResolvedValueOnce(reply('one'));
  await startSend(ref, { ...request, environmentId: 'e1' });
  expect(now().ended).toMatchObject({ result: reply('one'), environmentId: 'e1' });

  const second = Promise.withResolvers<HttpSendOutcome>();
  httpApi.send.mockReturnValueOnce(second.promise);
  const sending = startSend(ref, request);
  void startSend(ref, request);
  await vi.waitFor(() => expect(now().running).toBeDefined());
  void startSend(ref, request);
  expect(httpApi.send).toHaveBeenCalledTimes(2);
  expect(now()).toMatchObject({ running: {}, ended: { result: reply('one') } });
  expect(httpApi.discard).not.toHaveBeenCalled();

  second.resolve(reply('two'));
  await sending;
  expect(now()).toMatchObject({ ended: { result: reply('two') } });
  expect(now().running).toBeUndefined();
  expect(httpApi.discard).toHaveBeenCalledExactlyOnceWith(['one']);
});

it('waits for the answer to a question', async () => {
  httpApi.send.mockResolvedValueOnce({ kind: 'ask', ask: { ...ask, canRemember: false } });
  await startSend(ref, request);
  expect(now().running?.ask?.origin).toBe('https://b.test');
  httpApi.answer.mockResolvedValueOnce(reply('one'));
  await answerSend(ref, { isAllowed: true });
  expect(httpApi.answer).toHaveBeenCalledWith({ sendId: sentId(), isAllowed: true });
  expect(now()).toMatchObject({ ended: { result: reply('one') } });
  expect(now().running).toBeUndefined();
});

it('shows an error of the call itself as a failed send', async () => {
  httpApi.send.mockRejectedValueOnce(new Error('Unlock your master secret key first.'));
  await startSend(ref, request);
  expect(now().ended?.result).toMatchObject({
    kind: 'failed',
    message: 'Unlock your master secret key first.'
  });
});

it('waits for the reply when it is cancelled while a database is asked', async () => {
  const late = Promise.withResolvers<HttpSendOutcome>();
  httpApi.send.mockReturnValueOnce(late.promise);
  const sending = startSend(ref, request);
  await vi.waitFor(() => expect(now().running).toBeDefined());
  followAsking({ sendId: sentId(), status: 201 });
  cancelSend(ref);
  expect(httpApi.cancel).toHaveBeenCalledWith(sentId());
  expect(now().running?.askingDatabase).toBe(201);
  late.resolve(reply('one'));
  await sending;
  expect(now()).toEqual({ ended: expect.objectContaining({ result: reply('one') }) });
});

it('lets go of a cancelled or dropped request, also of what still comes back for it', async () => {
  for (const end of [() => cancelSend(ref), () => dropSends('c1', new Set(['r1']))]) {
    const late = Promise.withResolvers<HttpSendOutcome>();
    httpApi.send.mockReturnValueOnce(late.promise);
    const sending = startSend(ref, request);
    await vi.waitFor(() => expect(now().running).toBeDefined());
    end();
    expect(httpApi.cancel).toHaveBeenLastCalledWith(sentId());
    expect(now().running).toBeUndefined();
    late.resolve(reply('late'));
    await sending;
    expect(now().ended).toBeUndefined();
    expect(httpApi.discard).toHaveBeenLastCalledWith(['late']);
  }
});

it('says of a request that is moved while it is sent that this ended it, and that it may have arrived', async () => {
  const to = { collectionId: 'c10', requestId: 'r1' };
  httpApi.send.mockResolvedValueOnce(reply('one'));
  await startSend(ref, request);
  const late = Promise.withResolvers<HttpSendOutcome>();
  httpApi.send.mockReturnValueOnce(late.promise);
  const sending = startSend(ref, request);
  await vi.waitFor(() => expect(now().running).toBeDefined());
  moveSends(ref, to);
  expect(httpApi.cancel).toHaveBeenCalledWith(sentId());
  expect(now(to).running).toBeUndefined();
  const result = now(to).ended?.result;
  expect(result).toMatchObject({ kind: 'failed', message: expect.stringContaining('moved') });
  expect(result).toMatchObject({ message: expect.stringContaining('may have received it') });
  expect(result).not.toHaveProperty('isUnsent');
  expect(httpApi.discard).toHaveBeenCalledExactlyOnceWith(['one']);
  late.resolve(reply('late'));
  await sending;
  expect(now(to).ended?.result).toBe(result);
  expect(now().ended).toBeUndefined();
  dropSends('c10');
});

it('drops the requests of one collection only', async () => {
  const other = { collectionId: 'c10', requestId: 'r1' };
  httpApi.send.mockResolvedValueOnce(reply('one')).mockResolvedValueOnce(reply('ten'));
  await startSend(ref, request);
  await startSend(other, request);
  dropSends('c1');
  expect(now().ended).toBeUndefined();
  expect(now(other).ended).toBeDefined();
  expect(httpApi.discard).toHaveBeenCalledExactlyOnceWith(['one']);
  dropSends('c10');
});

describe('a script from elsewhere', () => {
  const scripted = { ...request, name: 'Log in', scripts: { before: { text: 'theirs()' } } };
  const question = () => useScriptReviews.getState().waiting[0];

  beforeEach(() => {
    httpApi.checkScripts.mockResolvedValue([false]);
    httpApi.send.mockResolvedValue(reply('one'));
  });

  it('is asked about first, and a no sends nothing', async () => {
    const sending = startSend(ref, scripted);
    await vi.waitFor(() => expect(question()).toBeDefined());
    expect(question().scripts).toEqual([
      { phase: 'before', text: 'theirs()', requestNames: ['Log in'] }
    ]);
    expect(httpApi.send).not.toHaveBeenCalled();
    question().answer(false);
    await sending;
    expect(httpApi.allowScripts).not.toHaveBeenCalled();
    expect(httpApi.send).not.toHaveBeenCalled();
    expect(now()).toEqual({});
  });

  it('is allowed before the request is sent, but not sent once the request was let go of', async () => {
    const sending = startSend(ref, scripted);
    await vi.waitFor(() => expect(question()).toBeDefined());
    question().answer(true);
    await sending;
    expect(httpApi.allowScripts).toHaveBeenCalledExactlyOnceWith(['theirs()']);
    expect(httpApi.send.mock.lastCall?.[0]).toMatchObject({ scripts: scripted.scripts });
    expect(httpApi.allowScripts.mock.invocationCallOrder[0]).toBeLessThan(
      httpApi.send.mock.invocationCallOrder[0]
    );

    httpApi.send.mockClear();
    const dropped = startSend(ref, scripted);
    await vi.waitFor(() => expect(question()).toBeDefined());
    dropSends('c1');
    question().answer(true);
    await dropped;
    expect(httpApi.send).not.toHaveBeenCalled();
  });
});

describe('production', () => {
  const change = {
    ...request,
    environmentId: 'p',
    request: { ...request.request, method: 'post', url: '{{baseUrl}}/orders/{{id}}' }
  };
  const setEnvironment = (environment: Partial<HttpEnvironmentSummary>) =>
    useEnvironmentsStore.setState({
      environments: [
        {
          id: 'p',
          name: 'Live',
          baseUrl: 'https://live.test/',
          environment: 'production',
          asksBeforeChanges: true,
          variables: [],
          secrets: [],
          ...environment
        }
      ] as HttpEnvironmentSummary[]
    });

  beforeEach(() => {
    confirm.mockReset();
    httpApi.send.mockResolvedValue(reply('one'));
    setEnvironment({});
  });

  it('sends a change only after a yes, and asks once at a time', async () => {
    const answer = Promise.withResolvers<boolean>();
    confirm.mockReturnValueOnce(answer.promise);
    const first = startSend(ref, change);
    await startSend(ref, change);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toMatchObject({
      title: 'Send to Live?',
      message: expect.stringContaining('post https://live.test/orders/{{id}}')
    });
    answer.resolve(false);
    await first;
    expect(httpApi.send).not.toHaveBeenCalled();
    expect(now().running).toBeUndefined();

    confirm.mockResolvedValueOnce(true);
    await startSend(ref, change);
    expect(httpApi.send).toHaveBeenCalledOnce();
  });

  it.each([
    ['https://live.test/', '{{baseUrl}}orders', 'https://live.testorders'],
    ['', '{{baseUrl}}/orders', '{{baseUrl}}/orders']
  ])('names the address of base URL "%s" and %s', async (baseUrl, url, shown) => {
    setEnvironment({ baseUrl });
    confirm.mockResolvedValue(false);
    await startSend(ref, { ...change, request: { ...change.request, url } });
    expect(confirm.mock.lastCall?.[0]).toMatchObject({
      message: expect.stringContaining(`post ${shown}`)
    });
  });

  it.each([
    ['a request that only reads', { ...change, request: request.request }, {}],
    ['another environment', change, { environment: 'staging' as const }],
    ['an environment that is told not to', change, { asksBeforeChanges: false }],
    ['no environment', { ...change, environmentId: undefined }, {}]
  ])('does not ask for %s', async (_what, sending, environment) => {
    setEnvironment(environment);
    await startSend(ref, sending);
    expect(confirm).not.toHaveBeenCalled();
    expect(httpApi.send).toHaveBeenCalledOnce();
  });

  it('forgets what was wrong once that is mended, also when the answer is no', async () => {
    const problems = [{ kind: 'unknown-variable', name: 'id', place: 'url' }];
    httpApi.preview.mockResolvedValueOnce({ ok: false, problems });
    await startSend(ref, change);
    expect(now().ended?.result.kind).toBe('problems');
    httpApi.preview.mockResolvedValueOnce({ ok: true });
    confirm.mockResolvedValueOnce(false);
    await startSend(ref, change);
    expect(httpApi.send).not.toHaveBeenCalled();
    expect(now().ended).toBeUndefined();
  });

  it('knows production also before the window has listed the environments', async () => {
    const [environment] = useEnvironmentsStore.getState().environments;
    const { load } = useEnvironmentsStore.getState();
    const listing = vi.fn(() => {
      useEnvironmentsStore.setState({ environments: [environment] });
      return Promise.resolve();
    });
    useEnvironmentsStore.setState({ environments: [], load: listing });
    confirm.mockResolvedValueOnce(false);
    await startSend(ref, change);
    expect(confirm).toHaveBeenCalledOnce();

    listing.mockResolvedValue(undefined);
    useEnvironmentsStore.setState({ environments: [] });
    await startSend(ref, change);
    expect(now().ended?.result).toMatchObject({ kind: 'failed' });
    expect(httpApi.send).not.toHaveBeenCalled();
    useEnvironmentsStore.setState({ load });
  });

  it('completes a request only after a yes, and sends it nowhere once it is dropped', async () => {
    const complete = vi.fn().mockResolvedValue({ ...change, requestId: 'completed' });
    confirm.mockResolvedValueOnce(false);
    await startSend(ref, change, complete);
    expect(complete).not.toHaveBeenCalled();

    confirm.mockResolvedValue(true);
    await startSend(ref, change, complete);
    expect(httpApi.send.mock.lastCall?.[0].requestId).toBe('completed');

    httpApi.send.mockClear();
    confirm.mockImplementationOnce(() => {
      dropSends('c1');
      return Promise.resolve(true);
    });
    await startSend(ref, change, complete);
    expect(httpApi.send).not.toHaveBeenCalled();
    expect(now()).toEqual({});
  });
});

describe('a request with its own environment', () => {
  const own = {
    ...request,
    environmentId: 'mine',
    chosen: { environmentId: 'mine', source: { kind: 'request' as const }, outerId: 'outer' }
  };
  const { load } = useEnvironmentsStore.getState();
  const list = (mine: string | undefined, outer: string) => {
    const one = (id: string, name: string, environment: string) => ({
      ...{ id, name, environment, asksBeforeChanges: false },
      ...{ baseUrl: 'https://real.test', variables: [], secrets: [] }
    });
    const environments = [
      ...(mine ? [one('mine', 'Mine', mine)] : []),
      one('outer', 'Around', outer)
    ];
    // What the window had is old: production is read anew.
    useEnvironmentsStore.setState({
      environments: [],
      load: async () =>
        useEnvironmentsStore.setState({
          environments: environments as unknown as HttpEnvironmentSummary[]
        })
    });
  };
  beforeEach(() => {
    confirm.mockReset().mockResolvedValue(false);
    httpApi.send.mockResolvedValue(reply('one'));
  });
  afterEach(() => useEnvironmentsStore.setState({ load }));

  it.each([
    ['production', 'staging'],
    ['staging', 'production'],
    ['production', 'production']
  ])('asks once, also for a GET, when it is %s inside %s', async (mine, outer) => {
    list(mine, outer);
    const { chosen } = own;
    const values = [{ id: 'v', name: 'baseUrl', value: 'https://custom.test' }];
    await startSend(ref, {
      ...own,
      values,
      chosen: { ...chosen, values },
      request: { ...own.request, url: '{{baseUrl}}/a/{{id}}' }
    });
    expect(confirm).toHaveBeenCalledOnce();
    const { message } = confirm.mock.calls[0][0];
    expect(message).toMatch(/Mine.*Around/s);
    expect(message).toContain('GET https://custom.test/a/{{id}}');
    expect(httpApi.send).not.toHaveBeenCalled();
  });

  it('asks nothing without production, and keeps to itself where the choice is from', async () => {
    list('staging', 'development');
    await startSend(ref, own);
    expect(confirm).not.toHaveBeenCalled();
    expect(httpApi.send).toHaveBeenCalledOnce();
    expect(httpApi.send.mock.lastCall?.[0]).toMatchObject({ environmentId: 'mine' });
    expect(httpApi.send.mock.lastCall?.[0]).not.toHaveProperty('chosen');
  });

  it('is not sent when that is not on this device', async () => {
    list(undefined, 'staging');
    await startSend(ref, own);
    expect(now().ended?.result).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('not on this device')
    });
    expect(httpApi.send).not.toHaveBeenCalled();
  });
});
