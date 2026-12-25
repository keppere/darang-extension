// ──────────────────────────────────────────────
// ImportDialog.tsx: writes the documents of a file into a collection. The start of the file is shown before anything is
// written, and what became of every document after it.
// ──────────────────────────────────────────────

import { useReducer, useState, type Dispatch } from 'react';
import { FileUp } from 'lucide-react';
import { showOpenFileDialog } from '@host/renderer/files';
import { refreshHostDatabaseSchema } from '@host/renderer/query';
import { Button, Dialog, Input, SegmentedControl, Select } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import type { ExistingIdRule } from '@ext/dialect-mongodb/shared/transfer/ops';
import { ImportPreview } from './ImportPreview';
import { ImportReport } from './ImportReport';
import {
  collectionProblem,
  createImportState,
  importReducer,
  importRequest,
  type ImportAction,
  type ImportState
} from './importState';
import type { ImportSubject } from './transferDialog.store';
import { Note } from './TransferParts';
import { useImportPreview } from './useImportPreview';
import { useMongoJob } from './useMongoJob';

const FILE_FILTERS = [
  {
    name: 'JSON or CSV',
    extensions: ['json', 'jsonl', 'ndjson', 'csv', 'tsv', 'txt']
  },
  { name: 'All files', extensions: ['*'] }
];

const TARGETS: { value: 'existing' | 'new'; label: string }[] = [
  { value: 'existing', label: 'Existing collection' },
  { value: 'new', label: 'New collection' }
];

const ID_RULES: { value: ExistingIdRule; label: string }[] = [
  { value: 'report', label: 'Report the document as rejected' },
  { value: 'skip', label: 'Skip the document' },
  { value: 'replace', label: 'Replace the document that is there' }
];

export function ImportDialog({
  subject,
  onClose
}: {
  readonly subject: ImportSubject;
  readonly onClose: () => void;
}) {
  const { connectionId, database, collection, onWritten } = subject;
  const [state, dispatch] = useReducer(importReducer, collection, createImportState);
  const { run, start, stop } = useMongoJob(connectionId, 'mongo.import');
  const [fileProblem, setFileProblem] = useState<string>();
  useImportPreview(connectionId, state.look, dispatch);
  const request = importRequest(state, database);
  const isAsking = run.kind === 'idle';

  const chooseFile = async () => {
    setFileProblem(undefined);
    try {
      const filePath = await showOpenFileDialog(FILE_FILTERS);
      if (filePath) dispatch({ type: 'chooseFile', filePath });
    } catch (err) {
      setFileProblem(errorMessage(err));
    }
  };
  const runImport = async () => {
    if (!request) return;
    await start(request);
    if (request.collection === collection) onWritten?.();
    if (request.isNewCollection) await refreshHostDatabaseSchema(connectionId, database);
  };

  return (
    <Dialog
      isOpen
      // A running import can be stopped, not left alone.
      onClose={() => run.kind !== 'running' && onClose()}
      title={`Import into ${state.collection || (state.isNewCollection ? 'a new collection' : database)}`}
      size="lg"
      closeOnOverlayClick={false}
    >
      <div data-testid="mongo-import-dialog" className="contents">
        <Dialog.Body className="gap-4">
          {isAsking ? (
            <>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="mongo-import-choose-file"
                  onClick={() => void chooseFile()}
                >
                  <FileUp size={13} aria-hidden="true" />
                  Choose file…
                </Button>
                <ChosenFile filePath={state.look?.filePath} />
              </div>
              {fileProblem && <Note tone="error">{fileProblem}</Note>}
              <ImportPreview state={state} dispatch={dispatch} />
              <TargetFields state={state} dispatch={dispatch} database={database} />
            </>
          ) : (
            <ImportReport run={run} collection={state.collection} />
          )}
        </Dialog.Body>
        <Dialog.Footer>
          {isAsking && (
            <>
              <Button variant="secondary" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                data-testid="mongo-import-start"
                disabled={!request}
                onClick={() => void runImport()}
              >
                Import
              </Button>
            </>
          )}
          {run.kind === 'running' && (
            <Button
              variant="danger"
              size="sm"
              data-testid="mongo-transfer-stop"
              disabled={run.isStopping}
              onClick={stop}
            >
              {run.isStopping ? 'Stopping…' : 'Stop'}
            </Button>
          )}
          {(run.kind === 'ended' || run.kind === 'failed') && (
            <Button
              variant="primary"
              size="sm"
              data-testid="mongo-transfer-close"
              onClick={onClose}
            >
              Close
            </Button>
          )}
        </Dialog.Footer>
      </div>
    </Dialog>
  );
}

/** The folder gives way when there is no room: the name of the file says which one it is. */
function ChosenFile({ filePath }: { readonly filePath: string | undefined }) {
  if (filePath === undefined) {
    return (
      <span className="text-text-secondary min-w-0 truncate text-xs">
        Extended JSON (a document on each line, one after the other, or an array) or CSV
      </span>
    );
  }
  const nameAt = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1;
  return (
    <span
      className="text-text-secondary flex min-w-0 font-mono text-xs"
      title={filePath}
      data-testid="mongo-import-file"
    >
      <span className="min-w-0 truncate">{filePath.slice(0, nameAt)}</span>
      <span className="text-text-primary max-w-full shrink-0 truncate">
        {filePath.slice(nameAt)}
      </span>
    </span>
  );
}

function TargetFields({
  state,
  dispatch,
  database
}: {
  readonly state: ImportState;
  readonly dispatch: Dispatch<ImportAction>;
  readonly database: string;
}) {
  const { isNewCollection, collection, existingIds } = state;
  const problem = collectionProblem(state, database);
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-end gap-3">
        <SegmentedControl
          size="sm"
          label="Import into"
          value={isNewCollection ? 'new' : 'existing'}
          options={TARGETS}
          onChange={value => dispatch({ type: 'setIsNew', isNewCollection: value === 'new' })}
        />
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            aria-label="Collection"
            data-testid="mongo-import-collection"
            className="font-mono!"
            placeholder="Name of the collection"
            value={collection}
            spellCheck={false}
            aria-invalid={problem !== undefined}
            onChange={event => dispatch({ type: 'setCollection', collection: event.target.value })}
          />
        </div>
      </div>
      {problem && <Note tone="error">{problem}</Note>}
      <Select
        size="sm"
        label="When the _id is already there"
        options={ID_RULES}
        value={existingIds}
        onChange={event =>
          dispatch({ type: 'setExistingIds', existingIds: event.target.value as ExistingIdRule })
        }
      />
      {existingIds === 'replace' && (
        <Note tone="warning" testId="mongo-import-replace-warning">
          The whole document that is there is overwritten, fields the file does not have included.
          This cannot be undone.
        </Note>
      )}
    </section>
  );
}
