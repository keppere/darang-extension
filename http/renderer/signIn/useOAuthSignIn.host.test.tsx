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

import { useOAuthSignIn } from './useOAuthSignIn';

const signedIn: HttpSignInStatus = { isSignedIn: true, renewsItself: true };
const signedOut: HttpSignInStatus = { isSignedIn: false, renewsItself: false };
const show = (first: string) =>
  renderHook(
    ({ environmentId }) =>
      useOAuthSignIn({ environmentId, auth: undefined, collectionVariables: [] }, environmentId),
    { initialProps: { environmentId: first }, wrapper: StrictMode }
  );

beforeEach(() => {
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

it('cancels a sign-in with the environment it was for', async () => {
  const { result, rerender } = show('b');
  const answer = Promise.withResolvers<HttpSignInOutcome>();
  httpApi.startSignIn.mockReturnValueOnce(answer.promise);
  act(() => result.current.start());
  expect(result.current.isRunning).toBe(true);
  const { signInId } = httpApi.startSignIn.mock.lastCall?.[0] as { signInId: string };
  rerender({ environmentId: 'a' });
  expect(httpApi.cancel).toHaveBeenCalledExactlyOnceWith(signInId);
  await act(async () => answer.resolve({ kind: 'failed', message: 'late' }));
  expect(result.current.isRunning).toBe(false);
  expect(result.current.error).toBeUndefined();
});
