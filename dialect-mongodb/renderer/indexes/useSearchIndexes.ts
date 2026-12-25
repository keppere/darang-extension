import { useCallback, useEffect, useState } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import {
  isSearchIndexChanging,
  type MongoListSearchIndexesResult
} from '@ext/dialect-mongodb/shared/searchIndexOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';

/** The server says nothing when a build ends. */
const WATCH_INTERVAL_MS = 2_000;

export interface SearchIndexesState {
  /** The last answer, also while it is read again. */
  readonly answer?: MongoListSearchIndexesResult;
  readonly error?: string;
  readonly reload: () => void;
}

/** With `isWatched`, reads them again and again while one is being built or dropped. */
export function useSearchIndexes(
  { connectionId, database, collection }: MongoCollectionRef,
  isWatched = false
): SearchIndexesState {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const [request, setRequest] = useState(0);
  const [last, setLast] = useState<{
    request: number;
    answer?: MongoListSearchIndexesResult;
    error?: string;
  }>();
  const isLoading = isConnected && last?.request !== request;
  const reload = useCallback(() => setRequest(previous => previous + 1), []);

  useEffect(() => {
    if (!isLoading) return;
    const controller = new AbortController();
    const { signal } = controller;
    callMongo(connectionId, 'mongo.listSearchIndexes', { database, collection }, { signal }).then(
      answer => {
        if (!signal.aborted) setLast({ request, answer });
      },
      err => {
        if (signal.aborted) return;
        setLast(previous => ({ request, answer: previous?.answer, error: errorMessage(err) }));
      }
    );
    return () => controller.abort();
  }, [isLoading, request, connectionId, database, collection]);

  const isChanging =
    last?.answer?.kind === 'listed' &&
    last.error === undefined &&
    last.answer.indexes.some(isSearchIndexChanging);
  const isWaiting = isWatched && isConnected && isChanging && !isLoading;
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(reload, WATCH_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [isWaiting, reload]);

  return { answer: last?.answer, error: last?.error, reload };
}
