import { useEffect, useState } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import type {
  MongoValidation,
  MongoValidationRules
} from '@ext/dialect-mongodb/shared/validationOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { setValidationDraft, useValidationDraft, validationDraft } from './validationDrafts.store';
import { draftOf, isDraftChanged, type ValidationDraft } from './validationState';

export interface ValidationEditing {
  /** The rules on the server as they were last read. */
  readonly validation?: MongoValidation;
  readonly draft?: ValidationDraft;
  readonly isConnected: boolean;
  readonly error?: string;
  readonly change: (change: Partial<ValidationDraft>) => void;
  /** The server has these rules now. The draft stays as it is. */
  readonly noteRules: (rules: MongoValidationRules) => void;
  readonly reload: () => void;
}

/** Reads the rules when the part opens. A draft with changes is kept, whatever the server has now. */
export function useValidation(
  tabId: string,
  { connectionId, database, collection }: MongoCollectionRef
): ValidationEditing {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const draft = useValidationDraft(tabId);
  const [validation, setValidation] = useState<MongoValidation>();
  const [error, setError] = useState<string>();
  const isLoading = isConnected && !validation && error === undefined;

  useEffect(() => {
    if (!isLoading) return;
    const controller = new AbortController();
    const { signal } = controller;
    callMongo(connectionId, 'mongo.readValidator', { database, collection }, { signal }).then(
      read => {
        if (signal.aborted) return;
        const kept = validationDraft(tabId);
        if (!kept || !isDraftChanged(kept)) setValidationDraft(tabId, draftOf(read.rules));
        setValidation(read);
      },
      err => {
        if (!signal.aborted) setError(errorMessage(err));
      }
    );
    return () => controller.abort();
  }, [isLoading, tabId, connectionId, database, collection]);

  return {
    validation,
    draft,
    isConnected,
    error,
    change: change => {
      if (draft) setValidationDraft(tabId, { ...draft, ...change });
    },
    noteRules: rules => setValidation(known => known && { ...known, rules }),
    reload: () => {
      setError(undefined);
      setValidation(undefined);
    }
  };
}
