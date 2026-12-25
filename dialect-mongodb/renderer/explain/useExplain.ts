import { useEffect, useReducer, type Dispatch } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import { readExplainPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { errorMessage } from '@shared/utils/errors';
import { callMongo } from '../mongo.api';
import { rememberedExplain, rememberExplain } from './explainMemory';
import {
  explainReducer,
  FIRST_EXPLAIN,
  resumedExplain,
  type ExplainAction,
  type ExplainState
} from './explainState';
import type { MongoExplainTabPayload } from './explainTabKind';

export interface Explain {
  readonly state: ExplainState;
  readonly dispatch: Dispatch<ExplainAction>;
  readonly isConnected: boolean;
}

/** Plans the query when the tab opens, and explains it again on request. For one `askId`: mount it anew for another. */
export function useExplain(
  tabId: string,
  { connectionId, database, query, askId }: MongoExplainTabPayload
): Explain {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const [state, dispatch] = useReducer(explainReducer, undefined, () =>
    resumedExplain(rememberedExplain(tabId, askId) ?? FIRST_EXPLAIN)
  );
  useEffect(() => rememberExplain(tabId, askId, state), [tabId, askId, state]);

  const { load } = state;
  useEffect(() => {
    if (!isConnected || load.kind !== 'loading') return;
    const { id, mode, confirmed } = load;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { database, query, mode, confirmed };
    callMongo(connectionId, 'mongo.explain', request, { signal })
      .then(({ replyEjson }) => {
        if (signal.aborted) return;
        const reply = readEjson(replyEjson);
        dispatch({ type: 'answered', id, answer: { reply, plan: readExplainPlan(reply) } });
      })
      .catch((err: unknown) => {
        if (!signal.aborted) dispatch({ type: 'failed', id, message: errorMessage(err) });
      });
    return () => {
      controller.abort();
      // Connecting again must not run the query again by itself.
      if (mode === 'executionStats') dispatch({ type: 'interrupted', id });
    };
  }, [isConnected, load, connectionId, database, query]);

  return { state, dispatch, isConnected };
}
