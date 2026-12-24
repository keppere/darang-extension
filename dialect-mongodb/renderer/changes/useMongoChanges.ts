import { useEffect, useEffectEvent, useReducer, type Dispatch } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type { MongoChangesTabPayload } from '../collectionTabs';
import { openChanges } from './changes.api';
import { rememberChanges, rememberedChanges } from './changesMemory';
import {
  changesReducer,
  createChangesState,
  wantsStream,
  type ChangesAction,
  type ChangesState
} from './changesState';

const REOPEN_MS = 1_000;

export interface MongoChanges {
  readonly state: ChangesState;
  readonly dispatch: Dispatch<ChangesAction>;
  readonly isConnected: boolean;
}

/** Keeps a stream open while the tab is there, is connected and is not paused. */
export function useMongoChanges(
  tabId: string,
  { connectionId, database, collection }: MongoChangesTabPayload
): MongoChanges {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const [state, dispatch] = useReducer(
    changesReducer,
    tabId,
    id => rememberedChanges(id) ?? createChangesState(collection)
  );
  if (state.collection !== collection) dispatch({ type: 'renamed', collection });
  const { runId } = state;
  const isOpen = isConnected && wantsStream(state);

  useEffect(() => rememberChanges(tabId, state), [tabId, state]);

  // The position moves with every change, which must not start another stream.
  const open = useEffectEvent(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { query, positionEjson } = state;
    const request = { database, collection, ...query, positionEjson };
    const close = openChanges(connectionId, request, {
      onItems: (items, dropped) => dispatch({ type: 'received', items, dropped }),
      onEnd: failure => {
        if (failure) dispatch({ type: 'failed', failure });
        // The connection closed. If it comes back by itself, nothing else starts the stream again.
        else timer = setTimeout(() => dispatch({ type: 'resume' }), REOPEN_MS);
      }
    });
    return () => {
      clearTimeout(timer);
      close();
    };
  });
  useEffect(() => {
    if (!isOpen) return;
    return open();
  }, [isOpen, runId]);

  return { state, dispatch, isConnected };
}
