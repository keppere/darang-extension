import { useEffect, useState } from 'react';
import type { MongoValidatorTest } from '@ext/dialect-mongodb/shared/validationOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';

export type CheckOutcome =
  | { readonly kind: 'done'; readonly test: MongoValidatorTest }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'stopped' };

export interface RulesCheck {
  /** The validator that is or was checked. */
  readonly checkedEjson?: string;
  readonly isRunning: boolean;
  readonly outcome?: CheckOutcome;
  readonly start: (validatorEjson: string) => void;
  readonly stop: () => void;
}

/** Counts the documents that break a draft: `initial` at once, others with `start`. Closing it stops it on the server. */
export function useRulesCheck(
  { connectionId, database, collection }: MongoCollectionRef,
  initial?: string
): RulesCheck {
  const [checkedEjson, setCheckedEjson] = useState(initial);
  const [outcome, setOutcome] = useState<CheckOutcome>();
  const isRunning = checkedEjson !== undefined && !outcome;

  useEffect(() => {
    if (!isRunning) return;
    const controller = new AbortController();
    const { signal } = controller;
    callMongo(
      connectionId,
      'mongo.testValidator',
      { database, collection, validatorEjson: checkedEjson },
      { signal }
    ).then(
      test => {
        if (!signal.aborted) setOutcome({ kind: 'done', test });
      },
      err => {
        if (!signal.aborted) setOutcome({ kind: 'failed', message: errorMessage(err) });
      }
    );
    return () => controller.abort();
  }, [isRunning, connectionId, database, collection, checkedEjson]);

  return {
    checkedEjson,
    isRunning,
    outcome,
    start: validatorEjson => {
      setCheckedEjson(validatorEjson);
      setOutcome(undefined);
    },
    stop: () => setOutcome({ kind: 'stopped' })
  };
}
