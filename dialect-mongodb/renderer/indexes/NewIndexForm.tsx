import { useReducer, type ReactNode } from 'react';
import { Button } from '@host/renderer/ui';
import {
  indexFormReducer,
  readIndexForm,
  startIndexForm,
  type IndexFormStart
} from '@ext/dialect-mongodb/shared/indexForm';
import type { MongoCreateIndexResult } from '@ext/dialect-mongodb/shared/indexOps';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { useSubmit } from '../useSubmit';
import { IndexFormFields } from './IndexFormFields';
import { confirmExpiryNow } from './useSaveIndexes';

/** One new index, built from its own button. */
export function NewIndexForm({
  target: { connectionId, database, collection },
  start,
  onClose,
  onCreated,
  children
}: {
  readonly target: MongoCollectionRef;
  readonly start: IndexFormStart;
  readonly onClose: () => void;
  readonly onCreated: (result: MongoCreateIndexResult) => void;
  /** Above the form. */
  readonly children: ReactNode;
}) {
  const [form, dispatch] = useReducer(indexFormReducer, start, startIndexForm);
  const { isRunning, error, hasTried, submit, cancel } = useSubmit(onClose);
  const result = readIndexForm(form);
  const problems = hasTried && !result.ok ? result.problems : {};

  const create = async () => {
    if (result.ok && result.request.expireAfterSeconds === 0) {
      if (!(await confirmExpiryNow({ database, collection }))) return;
    }
    submit(
      result.ok &&
        (async signal => {
          const request = { database, collection, ...result.request };
          return callMongo(connectionId, 'mongo.createIndex', request, { signal });
        }),
      onCreated
    );
  };

  return (
    <div data-testid="mongo-new-index" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        {children}
        <IndexFormFields form={form} problems={problems} dispatch={dispatch} />
      </div>
      <div className="border-border-subtle flex items-center justify-end gap-2 border-t px-3 py-2">
        {error && (
          <p
            role="alert"
            data-testid="mongo-index-error"
            className="text-error m-0 min-w-0 flex-1 text-xs wrap-anywhere"
          >
            {error}
          </p>
        )}
        <Button variant="secondary" size="sm" onClick={cancel}>
          {isRunning ? 'Stop' : 'Cancel'}
        </Button>
        <Button
          variant="primary"
          size="sm"
          data-testid="mongo-index-create"
          loading={isRunning}
          onClick={() => void create()}
        >
          Create Index
        </Button>
      </div>
    </div>
  );
}
