import { useEffect, useState } from 'react';
import type { ExplainPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import type { MongoListIndexesResult } from '@ext/dialect-mongodb/shared/indexOps';
import { suggestIndex, type IndexSuggestion } from '@ext/dialect-mongodb/shared/indexSuggestion';
import type { MongoCollectionInfo } from '@ext/dialect-mongodb/shared/ops';
import { errorMessage } from '@shared/utils/errors';
import { callMongo } from '../mongo.api';
import type { MongoExplainTabPayload } from './explainTabKind';

export type SuggestionReading =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | {
      readonly kind: 'known';
      readonly suggestion: IndexSuggestion;
      /** Why no index can be created here, such as a read-only connection. */
      readonly createRefusal?: string;
    };

interface CollectionFacts {
  readonly collection: Pick<MongoCollectionInfo, 'kind' | 'optionsEjson'>;
  readonly list?: MongoListIndexesResult;
}

async function readCollection(
  connectionId: string,
  database: string,
  name: string | undefined,
  signal: AbortSignal
): Promise<CollectionFacts> {
  if (name === undefined) return { collection: { kind: 'collection', optionsEjson: '{}' } };
  const target = { database, collection: name };
  const collection = await callMongo(connectionId, 'mongo.collectionInfo', target, { signal });
  // A view has none to list, and nothing is suggested for a time series collection.
  if (collection.kind !== 'collection') return { collection };
  const list = await callMongo(connectionId, 'mongo.listIndexes', target, { signal });
  return { collection, list };
}

/** An index for the explained query, worked out again with each new plan and the indexes that are there by then. */
export function useIndexSuggestion(
  { connectionId, database, collection, query }: MongoExplainTabPayload,
  plan: ExplainPlan,
  isConnected: boolean
): SuggestionReading {
  const [answer, setAnswer] = useState<{ plan: ExplainPlan; reading: SuggestionReading }>();
  const isWanted = isConnected && answer?.plan !== plan;

  useEffect(() => {
    if (!isWanted) return;
    const controller = new AbortController();
    const { signal } = controller;
    readCollection(connectionId, database, collection, signal)
      .then(({ collection: facts, list }): SuggestionReading => {
        const input = { query, plan, indexes: list?.indexes ?? [], collection: facts };
        return {
          kind: 'known',
          suggestion: suggestIndex(input),
          createRefusal: list?.changeRefusal
        };
      })
      .catch((err: unknown): SuggestionReading => ({ kind: 'failed', message: errorMessage(err) }))
      .then(reading => {
        if (!signal.aborted) setAnswer({ plan, reading });
      });
    return () => controller.abort();
  }, [isWanted, connectionId, database, collection, query, plan]);

  return answer?.plan === plan ? answer.reading : { kind: 'loading' };
}
