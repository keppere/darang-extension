// ──────────────────────────────────────────────
// useMongoDocuments.ts: runs the requests the state of a Documents tab holds. A request that is replaced, stopped or
// unmounted is aborted, which stops it on the server, and its answer is dropped.
// ──────────────────────────────────────────────

import { useEffect, useEffectEvent, useReducer, type Dispatch } from 'react';
import { log as rootLog } from '@host/renderer/log';
import { useHostConnectionStatuses } from '@host/renderer/query';
import { shownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import { readEjsonObject } from '@ext/dialect-mongodb/shared/mongoEjson';
import { errorMessage } from '@shared/utils/errors';
import { callMongo } from '../mongo.api';
import type { MongoDocumentsTabPayload } from './mongoDocumentsTabKind';
import { rememberSettings, rememberedSettings } from './documentsMemory';
import { forgetAskedFilter, useAskedFilter } from './askedFilters.store';
import {
  createDocumentsState,
  documentsReducer,
  type DocumentsAction,
  type DocumentsState
} from './documentsState';

const log = rootLog.child('mongo-documents');

interface PendingRequest {
  readonly id: number;
}

/** Runs `request` while it is the current one. `run` gives the action that carries its answer. */
function useRequest<R extends PendingRequest>(
  request: R | undefined,
  run: (request: R, signal: AbortSignal) => Promise<DocumentsAction>,
  failed: (id: number, message: string) => DocumentsAction,
  dispatch: Dispatch<DocumentsAction>
): void {
  const start = useEffectEvent(async (current: R, signal: AbortSignal) => {
    let answer: DocumentsAction;
    try {
      answer = await run(current, signal);
    } catch (err) {
      answer = failed(current.id, errorMessage(err));
    }
    if (!signal.aborted) dispatch(answer);
  });
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void start(request, controller.signal);
    return () => controller.abort();
  }, [request]);
}

export interface MongoDocuments {
  readonly state: DocumentsState;
  readonly dispatch: Dispatch<DocumentsAction>;
  readonly isConnected: boolean;
}

export function useMongoDocuments(
  tabId: string,
  { connectionId, database, collection }: MongoDocumentsTabPayload
): MongoDocuments {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const [state, dispatch] = useReducer(documentsReducer, tabId, id =>
    createDocumentsState(rememberedSettings(id))
  );
  const { draft, query, localSort, expanded, frozenColumn, showsOptions, view, format } = state;
  const { load, count, info, stubRead } = state;

  useEffect(() => {
    rememberSettings(tabId, {
      draft,
      query,
      localSort,
      expanded,
      frozenColumn,
      showsOptions,
      view,
      format
    });
  }, [tabId, draft, query, localSort, expanded, frozenColumn, showsOptions, view, format]);

  const askedFilter = useAskedFilter(tabId);
  useEffect(() => {
    if (askedFilter === undefined) return;
    dispatch({ type: 'edit', field: 'filter', text: askedFilter });
    dispatch({ type: 'run' });
    forgetAskedFilter(tabId);
  }, [tabId, askedFilter]);

  const target = { database, collection };
  /** A request made while disconnected waits for the connection. */
  const whenConnected = <R>(request: R): R | undefined => (isConnected ? request : undefined);

  useRequest(
    whenConnected(load.kind === 'loading' ? load : undefined),
    async ({ id, limit, start }, signal) => {
      const startedAt = performance.now();
      const request = { ...target, ...query, limit, start };
      const page = await callMongo(connectionId, 'mongo.findPage', request, { signal });
      const documents = page.documents.map(shownDocument);
      const elapsedMs = performance.now() - startedAt;
      return { ...page, type: 'pageLoaded', id, documents, elapsedMs };
    },
    (id, message) => ({ type: 'pageFailed', id, message }),
    dispatch
  );

  useRequest(
    whenConnected(count.kind === 'counting' ? count : undefined),
    async ({ id, isExact }, signal) => {
      // Without a filter the server would answer with its estimate.
      const counted = isExact
        ? { filterEjson: query.filterEjson ?? '{}', collationEjson: query.collationEjson }
        : {};
      const request = { ...target, ...counted };
      const result = await callMongo(connectionId, 'mongo.count', request, { signal });
      return { type: 'counted', id, result };
    },
    (id, message) => {
      log.warn('count failed', { connectionId });
      return { type: 'countFailed', id, message };
    },
    dispatch
  );

  useRequest(
    whenConnected(info.kind === 'loading' ? info : undefined),
    async ({ id }, signal) => {
      const loaded = await callMongo(connectionId, 'mongo.collectionInfo', target, { signal });
      return { type: 'infoLoaded', id, info: loaded };
    },
    (id, message) => ({ type: 'infoFailed', id, message }),
    dispatch
  );

  useRequest(
    whenConnected(stubRead),
    async ({ id, keyEjson }, signal) => {
      const request = { ...target, keyEjson };
      const read = await callMongo(connectionId, 'mongo.readDocument', request, { signal });
      const { documentEjson: text } = read;
      return { type: 'stubLoaded', id, value: text === undefined ? text : readEjsonObject(text) };
    },
    (id, message) => ({ type: 'stubFailed', id, message }),
    dispatch
  );

  return { state, dispatch, isConnected };
}
