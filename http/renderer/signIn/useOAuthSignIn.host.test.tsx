// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HttpSignInOutcome, HttpSignInStatus } from '@ext/http/shared/send.types';

const { httpApi } = vi.hoisted(() => ({
  httpApi: {
    signInStatus: vi.fn(),
    startSignIn: vi.fn(),
    answerSignIn: vi.fn(),
    forgetSignIn: vi.fn(),
    cancel: vi.fn(),
    listEnvironments: vi.fn()
  }
}));
vi.mock('../http.api', () => ({ httpApi }));

import { refuseSend } from '../request/sends.store';
import { useOAuthSignIn, useSignInsStore } from './useOAuthSignIn';

const signedIn: HttpSignInStatus = { isSignedIn: true, renewsItself: true };
const signedOut: HttpSignInStatus = { isSignedIn: false, renewsItself: false };
const show = (first: string) =>
  renderHook(
    ({ environmentId }) =>
      useOAuthSignIn({ environmentId, auth: undefined, collectionVariables: [] }, environmentId),
    { initialProps: { environmentId: first }, wrapper: StrictMode }
  );

beforeEach(() => {
  useSignInsStore.setState({ signIns: {} });
  for (const mock of Object.values(httpApi)) mock.mockReset().mockResolvedValue(undefined);
  httpApi.signInStatus.mockImplementation(({ environmentId }: { environmentId: string }) =>
    Promise.resolve(environmentId === 'a' ? signedIn : signedOut)
  );
});
afterEach(cleanup);

it('never shows the sign-in of one environment for another', async () => {
  const { result, rerender } = show('a');
  await waitFor(() => expect(result.current.status).toEqual(signedIn));
  const slow = Promise.withResolvers<HttpSignInStatus>();
  httpApi.signInStatus.mockReturnValue(slow.promise);
  rerender({ environmentId: 'b' });
  expect(result.current.status).toBeUndefined();
  await act(async () => slow.resolve(signedOut));
  expect(result.current.status).toEqual(signedOut);
});

it('asks again after a send, which can sign in by itself', async () => {
  const { result } = show('b');
  await waitFor(() => expect(result.current.status).toEqual(signedOut));
  httpApi.signInStatus.mockResolvedValue(signedIn);
  act(() => refuseSend({ collectionId: 'c', requestId: 'r' }, 'any result'));
  await waitFor(() => expect(result.current.status).toEqual(signedIn));
});

it('leaves another environment alone when an old one is forgotten late', async () => {
  const { result, rerender } = show('b');
  await waitFor(() => expect(result.current.status).toEqual(signedOut));
  const forgetting = Promise.withResolvers<void>();
  httpApi.forgetSignIn.mockReturnValueOnce(forgetting.promise);
  void result.current.forget();
  rerender({ environmentId: 'a' });
  await waitFor(() => expect(result.current.status).toEqual(signedIn));
  await act(async () => forgetting.reject(new Error('locked')));
  expect(result.current.status).toEqual(signedIn);
  expect(result.current.error).toBeUndefined();
});

it('goes on with a sign-in while something else is shown, and shows its end to who comes back', async () => {
  const { result, rerender, unmount } = show('b');
  await waitFor(() => expect(result.current.status).toEqual(signedOut));
  const answer = Promise.withResolvers<HttpSignInOutcome>();
  httpApi.startSignIn.mockReturnValueOnce(answer.promise);
  act(() => result.current.start());
  expect(result.current.isRunning).toBe(true);
  rerender({ environmentId: 'a' });
  expect(result.current.isRunning).toBe(false);
  unmount();
  expect(show('b').result.current.isRunning).toBe(true);
  expect(httpApi.cancel).not.toHaveBeenCalled();
  cleanup();
  await act(async () => answer.resolve({ kind: 'failed', message: 'The user said no.' }));
  const back = show('b').result;
  expect(back.current.isRunning).toBe(false);
  expect(back.current.error).toBe('The user said no.');
});

it('ends an earlier sign-in that listens at the same port, and one the user cancels', async () => {
  const at = (clientId: string, path = '') =>
    renderHook(() =>
      useOAuthSignIn(
        {
          environmentId: 'a',
          collectionVariables: [],
          auth: {
            kind: 'oauth2',
            grant: 'authorization-code',
            authorizationUrl: 'https://id.test',
            tokenUrl: 'https://id.test/t',
            clientId,
            clientSecret: '',
            scope: '',
            redirectUrl: `http://127.0.0.1:8080/${path}`
          }
        },
        clientId
      )
    ).result;
  httpApi.startSignIn.mockReturnValue(new Promise(() => undefined));
  const [first, second] = [at('one'), at('two', 'back')];
  act(() => first.current.start());
  const freed = Promise.withResolvers<void>();
  httpApi.cancel.mockReturnValueOnce(freed.promise);
  act(() => second.current.start());
  expect(first.current.isRunning).toBe(false);
  expect(second.current.isRunning).toBe(true);
  expect(httpApi.startSignIn).toHaveBeenCalledOnce();
  await act(async () => freed.resolve());
  expect(httpApi.startSignIn).toHaveBeenCalledTimes(2);
  act(() => second.current.cancel());
  expect(second.current.isRunning).toBe(false);
  expect(httpApi.cancel).toHaveBeenCalledTimes(2);
});

it('does not forget a sign-in for a status that was read before it', async () => {
  const early = Promise.withResolvers<HttpSignInStatus>();
  httpApi.signInStatus.mockReturnValueOnce(early.promise);
  const { result } = show('c');
  const status = { isSignedIn: true, renewsItself: true };
  httpApi.startSignIn.mockResolvedValueOnce({ kind: 'signed-in', status });
  await act(async () => result.current.start());
  expect(result.current.status).toEqual(status);
  await act(async () => early.resolve(signedOut));
  expect(result.current.status).toEqual(status);
});
