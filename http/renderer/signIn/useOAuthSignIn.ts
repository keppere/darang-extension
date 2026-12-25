import { useEffect, useEffectEvent } from 'react';
import { create } from 'zustand';
import { fillProblemText } from '@ext/http/shared/fillProblemText';
import type {
  HttpAsk,
  HttpSignInOutcome,
  HttpSignInStatus,
  HttpSignInTarget
} from '@ext/http/shared/send.types';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';

const log = rootLog.child('http-sign-in');

interface SignInState {
  status?: HttpSignInStatus;
  /** Of the sign-in that is under way. */
  signInId?: string;
  /** Where the browser comes back to, when the sign-in names it. */
  redirectUrl?: string;
  ask?: HttpAsk;
  error?: string;
}

/**
 * By target. A sign-in goes on in the browser while the user looks at something else here, so it belongs to no
 * component. The main process ends one that nobody finishes.
 */
export const useSignInsStore = create<{ signIns: Readonly<Record<string, SignInState>> }>(() => ({
  signIns: {}
}));

const NONE: SignInState = {};

const stateOf = (key: string): SignInState => useSignInsStore.getState().signIns[key] ?? NONE;

const change = (key: string, state: SignInState): void =>
  useSignInsStore.setState(({ signIns }) => ({ signIns: { ...signIns, [key]: state } }));

function errorOf(outcome: Exclude<HttpSignInOutcome, { kind: 'ask' }>): string | undefined {
  switch (outcome.kind) {
    case 'failed':
      return outcome.message;
    case 'problems':
      return outcome.problems.map(fillProblemText).join(' ');
    case 'signed-in':
    case 'cancelled':
      return undefined;
    default:
      return outcome satisfies never;
  }
}

async function follow(
  key: string,
  signInId: string,
  work: Promise<HttpSignInOutcome>
): Promise<void> {
  const outcome = await work.catch((err: unknown): HttpSignInOutcome => ({
    kind: 'failed',
    message: errorMessage(err)
  }));
  const state = stateOf(key);
  if (state.signInId !== signInId) return;
  if (outcome.kind === 'ask') {
    change(key, { ...state, ask: outcome.ask });
    return;
  }
  const status = outcome.kind === 'signed-in' ? outcome.status : state.status;
  change(key, { status, error: errorOf(outcome) });
}

function cancel(key: string): void {
  const { signInId, status } = stateOf(key);
  if (!signInId) return;
  change(key, { status });
  void bestEffort(httpApi.cancel(signInId), 'cancel a sign-in', log);
}

function start(key: string, target: HttpSignInTarget): void {
  const { signInId: running, status } = stateOf(key);
  if (running) return;
  const redirectUrl = target.auth?.kind === 'oauth2' ? target.auth.redirectUrl : undefined;
  // Only one can listen at an address: an earlier one, of settings that were changed since, makes way.
  for (const [other, state] of Object.entries(useSignInsStore.getState().signIns)) {
    if (redirectUrl && state.redirectUrl === redirectUrl) cancel(other);
  }
  const signInId = crypto.randomUUID();
  change(key, { status, signInId, redirectUrl });
  void follow(key, signInId, httpApi.startSignIn({ ...target, signInId }));
}

function answer(key: string, given: { isAllowed: boolean; shouldRemember?: boolean }): void {
  const { signInId, ...state } = stateOf(key);
  if (!signInId) return;
  change(key, { ...state, signInId, ask: undefined });
  const answered = follow(key, signInId, httpApi.answerSignIn({ sendId: signInId, ...given }));
  // It now lists one more address.
  if (given.isAllowed && given.shouldRemember) {
    void answered.then(() => useEnvironmentsStore.getState().load());
  }
}

async function forget(key: string, target: HttpSignInTarget): Promise<void> {
  try {
    await httpApi.forgetSignIn(target);
    change(key, { ...stateOf(key), status: { isSignedIn: false, renewsItself: false } });
  } catch (err) {
    change(key, { ...stateOf(key), error: errorMessage(err) });
  }
}

/** Signs in to an OAuth 2.0 provider, and knows whether somebody is. `targetKey` changes when the target does. */
export function useOAuthSignIn(target: HttpSignInTarget, targetKey: string) {
  const state = useSignInsStore(s => s.signIns[targetKey] ?? NONE);
  const readStatus = useEffectEvent(() => httpApi.signInStatus(target));
  useEffect(() => {
    let isCurrent = true;
    void bestEffort(readStatus(), 'read the sign-in status', log).then(status => {
      if (isCurrent && status) change(targetKey, { ...stateOf(targetKey), status });
    });
    return () => {
      isCurrent = false;
    };
  }, [targetKey]);

  return {
    status: state.status,
    ask: state.ask,
    error: state.error,
    isRunning: state.signInId !== undefined,
    start: () => start(targetKey, target),
    answer: (given: { isAllowed: boolean; shouldRemember?: boolean }) => answer(targetKey, given),
    cancel: () => cancel(targetKey),
    forget: () => forget(targetKey, target)
  };
}
