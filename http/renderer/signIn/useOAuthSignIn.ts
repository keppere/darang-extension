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
import { useLatestSendEnd } from '../request/sends.store';

const log = rootLog.child('http-sign-in');

interface SignInState {
  status?: HttpSignInStatus;
  /** Of the sign-in that is under way. */
  signInId?: string;
  /** Of this device, where the browser comes back to, when the sign-in names one. */
  port?: string;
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

async function cancel(key: string): Promise<void> {
  const { signInId, status } = stateOf(key);
  if (!signInId) return;
  change(key, { status });
  await bestEffort(httpApi.cancel(signInId), 'cancel a sign-in', log);
}

function portOf(target: HttpSignInTarget): string | undefined {
  const address = target.auth?.kind === 'oauth2' ? target.auth.redirectUrl : undefined;
  return address && URL.canParse(address) ? new URL(address).port || undefined : undefined;
}

function start(key: string, target: HttpSignInTarget): void {
  const { signInId: running, status } = stateOf(key);
  if (running) return;
  const port = portOf(target);
  // Only one can listen at a port: an earlier one, of settings that were changed since, makes way.
  const inTheWay = Object.entries(useSignInsStore.getState().signIns)
    .filter(([, state]) => port !== undefined && state.port === port)
    .map(([other]) => cancel(other));
  const signInId = crypto.randomUUID();
  change(key, { status, signInId, port });
  const work = async (): Promise<HttpSignInOutcome> => {
    if (inTheWay.length > 0) await Promise.all(inTheWay);
    if (stateOf(key).signInId !== signInId) return { kind: 'cancelled' };
    return httpApi.startSignIn({ ...target, signInId });
  };
  void follow(key, signInId, work());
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
    const status = await httpApi.signInStatus(target);
    change(key, { ...stateOf(key), status });
  } catch (err) {
    change(key, { ...stateOf(key), error: errorMessage(err) });
  }
}

/** Signs in to an OAuth 2.0 provider, and knows whether somebody is. `targetKey` changes when the target does. */
export function useOAuthSignIn(target: HttpSignInTarget, targetKey: string) {
  const state = useSignInsStore(s => s.signIns[targetKey] ?? NONE);
  const latestSendEnd = useLatestSendEnd();
  const readStatus = useEffectEvent(() => httpApi.signInStatus(target));
  useEffect(() => {
    let isCurrent = true;
    const known = stateOf(targetKey).status;
    void bestEffort(readStatus(), 'read the sign-in status', log).then(status => {
      // A sign-in that ended meanwhile knows better.
      const isNews = isCurrent && stateOf(targetKey).status === known;
      if (isNews && status) change(targetKey, { ...stateOf(targetKey), status });
    });
    return () => {
      isCurrent = false;
    };
    // A send with client credentials signs in by itself.
  }, [targetKey, latestSendEnd]);

  return {
    status: state.status,
    ask: state.ask,
    error: state.error,
    isRunning: state.signInId !== undefined,
    start: () => start(targetKey, target),
    answer: (given: { isAllowed: boolean; shouldRemember?: boolean }) => answer(targetKey, given),
    cancel: () => void cancel(targetKey),
    forget: () => forget(targetKey, target)
  };
}
