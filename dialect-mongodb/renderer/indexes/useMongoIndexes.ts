import { useCallback, useEffect, useState } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type { MongoListIndexesResult } from '@ext/dialect-mongodb/shared/indexOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';

export interface MongoIndexes {
  /** The last list, also while it is read again. */
  readonly list?: MongoListIndexesResult;
  readonly error?: string;
  readonly isConnected: boolean;
  readonly isLoading: boolean;
  readonly reload: () => void;
}

export function useMongoIndexes({
  connectionId,
  database,
  collection
}: MongoCollectionRef): MongoIndexes {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const [request, setRequest] = useState(0);
  const [answer, setAnswer] = useState<{
    request: number;
    list?: MongoListIndexesResult;
    error?: string;
  }>();
  const isLoading = isConnected && answer?.request !== request;

  useEffect(() => {
    if (!isLoading) return;
    const controller = new AbortController();
    const { signal } = controller;
    callMongo(connectionId, 'mongo.listIndexes', { database, collection }, { signal }).then(
      list => {
        if (!signal.aborted) setAnswer({ request, list });
      },
      err => {
        if (signal.aborted) return;
        setAnswer(previous => ({ request, list: previous?.list, error: errorMessage(err) }));
      }
    );
    return () => controller.abort();
  }, [isLoading, request, connectionId, database, collection]);

  const reload = useCallback(() => setRequest(previous => previous + 1), []);
  return { list: answer?.list, error: answer?.error, isConnected, isLoading, reload };
}
