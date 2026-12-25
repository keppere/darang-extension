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
import { httpApi } from '../http.api';

const log = rootLog.child('http-sign-in');

interface SignInState {
  /** Of the sign-in that is under way. */
  signInId?: string;
  ask?: HttpAsk;
  error?: string;
}

/** Signs in to an OAuth 2.0 provider, and knows whether somebody is. `targetKey` changes when the target does. */
export function useOAuthSignIn(target: HttpSignInTarget, targetKey: string) {
  const [status, setStatus] = useState<HttpSignInStatus>();
  const [state, setState] = useState<SignInState>({});
  const running = useRef<string>(undefined);

  const readStatus = useEffectEvent(() => httpApi.signInStatus(target));
  useEffect(() => {
    let isCurrent = true;
    void bestEffort(readStatus(), 'read the sign-in status', log).then(next => {
      if (isCurrent) setStatus(next);
    });
    return () => {
      isCurrent = false;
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
    if (outcome.kind === 'signed-in') setStatus(outcome.status);
    setState(
      outcome.kind === 'failed'
        ? { error: outcome.message }
        : outcome.kind === 'problems'
          ? { error: outcome.problems.map(fillProblemText).join(' ') }
          : {}
    );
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
    void follow(signInId, httpApi.answerSignIn({ sendId: signInId, ...given }));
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
      setStatus({ isSignedIn: false, renewsItself: false });
    } catch (err) {
      setState({ error: errorMessage(err) });
    }
  };
  return {
    status,
    isRunning: state.signInId !== undefined,
    ...state,
    start,
    answer,
    cancel,
    forget
  };
}
