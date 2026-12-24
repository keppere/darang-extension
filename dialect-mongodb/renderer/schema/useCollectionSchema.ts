import { useEffect, useState, useSyncExternalStore } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type { MongoSchemaAnalysis, SchemaBudgetName } from '@ext/dialect-mongodb/shared/schemaOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { cachedSchema, forgetSchemas, rememberSchema, subscribeSchemas } from './schemaCache';

type Ending = { readonly kind: 'failed'; readonly message: string } | { readonly kind: 'stopped' };

export interface CollectionSchema {
  readonly analysis?: MongoSchemaAnalysis;
  readonly isConnected: boolean;
  readonly isLoading: boolean;
  /** How the last analysis ended without a result. */
  readonly ending?: Ending;
  readonly stop: () => void;
  /** Reads the documents again, whatever is cached. */
  readonly refresh: () => void;
}

/**
 * The cached schema of a collection, analysed when it is wanted and there is none, or one of a smaller budget. Two
 * mounts, a stop and a close abort what runs, on the server too.
 */
export function useCollectionSchema(
  { connectionId, database, collection }: MongoCollectionRef,
  budget: SchemaBudgetName,
  isWanted = true
): CollectionSchema {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const cached = useSyncExternalStore(subscribeSchemas, () =>
    cachedSchema({ connectionId, database, collection })
  );
  const analysis = budget === 'small' || cached?.budget === 'full' ? cached : undefined;
  const [ending, setEnding] = useState<Ending>();
  const isLoading = isWanted && isConnected && !analysis && !ending;

  useEffect(() => {
    if (!isLoading) return;
    const controller = new AbortController();
    const { signal } = controller;
    const ref = { connectionId, database, collection };
    callMongo(
      connectionId,
      'mongo.analyseSchema',
      { database, collection, budget },
      { signal }
    ).then(
      result => {
        if (!signal.aborted) rememberSchema(ref, result);
      },
      err => {
        if (!signal.aborted) setEnding({ kind: 'failed', message: errorMessage(err) });
      }
    );
    return () => controller.abort();
  }, [isLoading, connectionId, database, collection, budget]);

  return {
    analysis,
    isConnected,
    isLoading,
    ending,
    stop: () => setEnding({ kind: 'stopped' }),
    refresh: () => {
      setEnding(undefined);
      forgetSchemas({ connectionId, database, collection });
    }
  };
}
