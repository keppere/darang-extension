import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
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
  /** Of the sign-in that is under way. */
  signInId?: string;
  ask?: HttpAsk;
  error?: string;
}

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

/** Signs in to an OAuth 2.0 provider, and knows whether somebody is. `targetKey` changes when the target does. */
export function useOAuthSignIn(target: HttpSignInTarget, targetKey: string) {
  const [known, setKnown] = useState<{ targetKey: string; status?: HttpSignInStatus }>();
  const [state, setState] = useState<SignInState>({});
  const running = useRef<string>(undefined);
  /** The target this shows. What comes back for one before it is let go of. */
  const shownTarget = useRef<string>(undefined);

  const readStatus = useEffectEvent(() => httpApi.signInStatus(target));
  useEffect(() => {
    let isCurrent = true;
    shownTarget.current = targetKey;
    void bestEffort(readStatus(), 'read the sign-in status', log).then(status => {
      if (isCurrent) setKnown({ targetKey, status });
    });
    return () => {
      isCurrent = false;
      shownTarget.current = undefined;
      // The browser page of a sign-in nobody waits for would answer to nobody.
      const signInId = running.current;
      running.current = undefined;
      setState({});
      if (signInId) void bestEffort(httpApi.cancel(signInId), 'cancel a sign-in', log);
    };
  }, [targetKey]);

  const follow = async (signInId: string, work: Promise<HttpSignInOutcome>) => {
    const outcome = await work.catch((err: unknown): HttpSignInOutcome => ({
      kind: 'failed',
      message: errorMessage(err)
    }));
    if (running.current !== signInId) return;
    if (outcome.kind === 'ask') {
      setState({ signInId, ask: outcome.ask });
      return;
    }
    running.current = undefined;
    if (outcome.kind === 'signed-in') setKnown({ targetKey, status: outcome.status });
    setState({ error: errorOf(outcome) });
  };

  const start = () => {
    if (running.current) return;
    const signInId = crypto.randomUUID();
    running.current = signInId;
    setState({ signInId });
    void follow(signInId, httpApi.startSignIn({ ...target, signInId }));
  };
  const answer = (given: { isAllowed: boolean; shouldRemember?: boolean }) => {
    const signInId = running.current;
    if (!signInId) return;
    setState({ signInId });
    const answered = follow(signInId, httpApi.answerSignIn({ sendId: signInId, ...given }));
    // It now lists one more address.
    if (given.isAllowed && given.shouldRemember) {
      void answered.then(() => useEnvironmentsStore.getState().load());
    }
  };
  const cancel = useCallback(() => {
    const signInId = running.current;
    running.current = undefined;
    setState({});
    if (signInId) void bestEffort(httpApi.cancel(signInId), 'cancel a sign-in', log);
  }, []);
  const forget = async () => {
    try {
      await httpApi.forgetSignIn(target);
      if (shownTarget.current !== targetKey) return;
      setKnown({ targetKey, status: { isSignedIn: false, renewsItself: false } });
    } catch (err) {
      if (shownTarget.current !== targetKey) return;
      setState(before => ({ ...before, error: errorMessage(err) }));
    }
  };
  return {
    status: known?.targetKey === targetKey ? known.status : undefined,
    isRunning: state.signInId !== undefined,
    ...state,
    start,
    answer,
    cancel,
    forget
  };
}
