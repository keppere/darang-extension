// ──────────────────────────────────────────────
// ExportDialog.tsx: writes a collection, the query of a Documents tab or the result of an aggregation to a file.
// ──────────────────────────────────────────────

import { useId, useReducer, useState, type Dispatch } from 'react';
import { showSaveFileDialog } from '@host/renderer/files';
import { formatBytesKB } from '@host/renderer/platform';
import { Button, Checkbox, Dialog, Input, SegmentedControl, Select } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoExportFormat } from '@ext/dialect-mongodb/shared/transfer/ops';
import type { DocumentsQuery } from '../documents/documentsState';
import { TextProblem } from '../documents/TextProblem';
import {
  createExportState,
  exportFormat,
  exportReducer,
  exportSource,
  hasQuery,
  readBackProblem,
  type ExportAction,
  type ExportSourceChoice,
  type ExportSourceResult,
  type ExportState
} from './exportState';
import type { ExportSubject } from './transferDialog.store';
import {
  countOf,
  DELIMITERS,
  EXPORT_FORMATS,
  fileFilters,
  Note,
  ProgressBar,
  Warnings
} from './TransferParts';
import { useMongoJob, type JobRun } from './useMongoJob';
import { useOfferedFields, type FieldsRead } from './useOfferedFields';

interface FormProps {
  readonly state: ExportState;
  readonly dispatch: Dispatch<ExportAction>;
}

export function ExportDialog({
  subject,
  onClose
}: {
  readonly subject: ExportSubject;
  readonly onClose: () => void;
}) {
  const { connectionId, database, collection, query } = subject;
  const [state, dispatch] = useReducer(exportReducer, query, createExportState);
  const { run, start, stop } = useMongoJob(connectionId, 'mongo.export');
  const [filePath, setFilePath] = useState('');
  const [fileProblem, setFileProblem] = useState<string>();
  const source = exportSource(state, query);
  const format = exportFormat(state);
  const isAsking = run.kind === 'idle';
  const fieldsRead = useOfferedFields(
    subject,
    isAsking && state.format === 'csv' && source.ok ? source.source : undefined,
    offered => dispatch({ type: 'fieldsRead', offered })
  );

  const chooseFileAndStart = async () => {
    if (!source.ok || !format) return;
    setFileProblem(undefined);
    try {
      const path = await showSaveFileDialog({
        defaultPath: defaultFileName(collection, format),
        filters: fileFilters(format.kind)
      });
      if (!path) return;
      setFilePath(path);
      await start({ database, collection, source: source.source, format, filePath: path });
    } catch (err) {
      setFileProblem(errorMessage(err));
    }
  };

  return (
    <Dialog
      isOpen
      // A running export can be stopped, not left alone.
      onClose={() => run.kind !== 'running' && onClose()}
      title={`Export ${collection}`}
      size="lg"
      closeOnOverlayClick={false}
    >
      <div data-testid="mongo-export-dialog" className="contents">
        <Dialog.Body className="gap-4">
          {isAsking ? (
            <>
              <SourceFields state={state} dispatch={dispatch} query={query} source={source} />
              <FormatFields state={state} dispatch={dispatch} fieldsRead={fieldsRead} />
              {fileProblem && <Note tone="error">{fileProblem}</Note>}
            </>
          ) : (
            <ExportRun run={run} filePath={filePath} />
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
                data-testid="mongo-export-start"
                disabled={!source.ok || !format}
                onClick={() => void chooseFileAndStart()}
              >
                Export…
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

const FILE_ENDINGS = { lines: 'jsonl', array: 'json', csv: 'csv' } as const;

/** A collection's name may hold what a file's name may not. */
function defaultFileName(collection: string, { kind }: MongoExportFormat): string {
  const name = collection.replace(/[\\/:*?"<>|]/g, '_');
  return `${name}.${FILE_ENDINGS[kind]}`;
}

// ── What to export ──

function SourceFields({
  state,
  dispatch,
  query,
  source
}: FormProps & {
  readonly query: DocumentsQuery | undefined;
  readonly source: ExportSourceResult;
}) {
  const problemId = useId();
  const options: { value: ExportSourceChoice; label: string }[] = [
    { value: 'all', label: 'Whole collection' },
    ...(hasQuery(query) ? [{ value: 'query' as const, label: 'Current query' }] : []),
    { value: 'pipeline', label: 'Aggregation' }
  ];
  return (
    <section className="flex flex-col gap-2">
      <SegmentedControl
        size="sm"
        label="Documents"
        value={state.source}
        options={options}
        onChange={value => dispatch({ type: 'setSource', source: value })}
      />
      {state.source === 'query' && query && (
        <pre
          data-testid="mongo-export-query"
          className="text-text-secondary bg-bg-surface border-border-subtle m-0 max-h-32 overflow-auto rounded border p-2 font-mono text-xs break-words whitespace-pre-wrap select-text"
        >
          {queryText(query)}
        </pre>
      )}
      {state.source === 'pipeline' && (
        <>
          <Input
            multiline
            rows={6}
            size="sm"
            label="Pipeline"
            data-testid="mongo-export-pipeline"
            className={`resize-y font-mono! ${source.ok ? '' : 'border-error!'}`}
            value={state.pipelineText}
            spellCheck={false}
            aria-invalid={!source.ok}
            aria-describedby={source.ok ? undefined : problemId}
            onChange={event => dispatch({ type: 'setPipeline', text: event.target.value })}
          />
          {!source.ok && (
            <TextProblem
              id={problemId}
              testId="mongo-export-pipeline-problem"
              text={state.pipelineText}
              problem={source.problem}
            />
          )}
        </>
      )}
    </section>
  );
}

const QUERY_PARTS = [
  ['filterEjson', 'Filter'],
  ['projectionEjson', 'Projection'],
  ['sortEjson', 'Sort'],
  ['collationEjson', 'Collation']
] as const;

function queryText(query: DocumentsQuery): string {
  return QUERY_PARTS.flatMap(([part, label]) => {
    const ejson = query[part];
    return ejson === undefined ? [] : `${label}: ${shellText(readEjson(ejson))}`;
  }).join('\n');
}

// ── How it is written ──

function FormatFields({
  state,
  dispatch,
  fieldsRead
}: FormProps & { readonly fieldsRead: FieldsRead }) {
  return (
    <section className="flex flex-col gap-2">
      <SegmentedControl
        size="sm"
        label="Format"
        value={state.format}
        options={EXPORT_FORMATS}
        onChange={format => dispatch({ type: 'setFormat', format })}
      />
      {state.format === 'csv' ? (
        <CsvFields state={state} dispatch={dispatch} fieldsRead={fieldsRead} />
      ) : (
        <>
          <Checkbox
            label="Relaxed: plain numbers and readable dates"
            checked={state.isRelaxed}
            onChange={event => dispatch({ type: 'setRelaxed', isRelaxed: event.target.checked })}
          />
          {state.isRelaxed ? (
            <Note tone="warning" testId="mongo-export-relaxed-warning">
              Relaxed files lose the types of numbers: an int, a long and a double are all written
              as a plain number, and an import has to guess. Leave this off for a copy that comes
              back exactly as it was.
            </Note>
          ) : (
            <Note>
              Every value keeps its BSON type, so an import gives back the same documents.
            </Note>
          )}
        </>
      )}
    </section>
  );
}

function CsvFields({
  state,
  dispatch,
  fieldsRead
}: FormProps & { readonly fieldsRead: FieldsRead }) {
  const [path, setPath] = useState('');
  const { fields } = state;
  const chosen = fields.filter(({ isChosen }) => isChosen).length;
  const notReadBack = readBackProblem(exportFormat(state));
  const add = () => {
    dispatch({ type: 'addField', path: path.trim() });
    setPath('');
  };
  return (
    <>
      <div className="flex items-end gap-3">
        <Select
          size="sm"
          label="Separator"
          options={DELIMITERS}
          value={state.delimiter}
          onChange={event => dispatch({ type: 'setDelimiter', delimiter: event.target.value })}
        />
        <Checkbox
          className="shrink-0 pb-1.5"
          label="Field names in the first row"
          checked={state.hasHeader}
          onChange={event => dispatch({ type: 'setHeader', hasHeader: event.target.checked })}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="text-text-secondary text-xs" data-testid="mongo-export-fields-status">
          {fieldsStatus(fieldsRead, chosen, fields.length)}
        </span>
        <Button
          className="ml-auto"
          variant="ghost"
          size="sm"
          onClick={() => dispatch({ type: 'chooseAll', isChosen: true })}
        >
          All
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => dispatch({ type: 'chooseAll', isChosen: false })}
        >
          None
        </Button>
      </div>
      <ul
        data-testid="mongo-export-fields"
        aria-label="Fields"
        className="border-border-subtle bg-bg-surface m-0 flex max-h-48 min-h-16 list-none flex-col gap-1 overflow-y-auto rounded border p-2"
      >
        {fields.map(field => (
          <li key={field.path}>
            <Checkbox
              label={field.path}
              checked={field.isChosen}
              onChange={event =>
                dispatch({ type: 'chooseField', path: field.path, isChosen: event.target.checked })
              }
            />
          </li>
        ))}
      </ul>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            label="Another field"
            data-testid="mongo-export-field-path"
            className="font-mono!"
            placeholder="address.city or items.0.sku"
            value={path}
            spellCheck={false}
            onChange={event => setPath(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              add();
            }}
          />
        </div>
        <Button variant="secondary" size="sm" disabled={path.trim() === ''} onClick={add}>
          Add
        </Button>
      </div>
      {fieldsRead.kind === 'failed' && (
        <Note tone="error">The fields could not be read: {fieldsRead.message}</Note>
      )}
      {fieldsRead.kind === 'read' && chosen === 0 && (
        <Note tone="warning" testId="mongo-export-no-field">
          {fieldsRead.documents === 0
            ? 'There are no documents to find fields in. A CSV file needs at least one: add it by its name, or choose another format.'
            : 'A CSV file needs at least one field.'}
        </Note>
      )}
      {notReadBack !== undefined && (
        <Note tone="warning" testId="mongo-export-not-read-back">
          An import cannot read this file as it is. {notReadBack}
        </Note>
      )}
      <Note testId="mongo-export-csv-rule">
        An array or a document goes into one cell as Extended JSON; a dotted path takes a single
        value out of it. A missing field and null are both an empty cell. A cell that a spreadsheet
        would run as a formula gets an apostrophe in front. CSV keeps no types: use EJSON for a copy
        that comes back as it was.
      </Note>
    </>
  );
}

function fieldsStatus(read: FieldsRead, chosen: number, total: number): string {
  if (read.kind === 'reading') return 'Reading the fields…';
  const count = `${chosen} of ${countOf(total, 'field')} chosen`;
  return read.kind === 'read'
    ? `${count}, found in the first ${countOf(read.documents, 'document')}`
    : count;
}

// ── While it runs, and after ──

function ExportRun({
  run,
  filePath
}: {
  readonly run: Exclude<JobRun<'mongo.export'>, { kind: 'idle' }>;
  readonly filePath: string;
}) {
  if (run.kind === 'running') {
    const { documents = 0, bytes = 0 } = run.progress ?? {};
    return (
      <div className="flex flex-col gap-2" data-testid="mongo-export-running">
        <ProgressBar label="Export" />
        <Note>
          {countOf(documents, 'document')}, {formatBytesKB(bytes)}
        </Note>
      </div>
    );
  }
  if (run.kind === 'failed') {
    return (
      <Note tone="error" testId="mongo-export-failed">
        The export failed: {run.message}
      </Note>
    );
  }
  const { outcome, documents, bytes, message } = run.result;
  if (outcome === 'finished') {
    return (
      <div className="flex flex-col gap-2" data-testid="mongo-export-finished">
        <p className="text-text-primary m-0 text-sm">
          {countOf(documents, 'document')} exported, {formatBytesKB(bytes)}.
        </p>
        <Note>
          <span className="font-mono">{filePath}</span>
        </Note>
        <Warnings warnings={run.result.warnings} />
      </div>
    );
  }
  return outcome === 'stopped' ? (
    <Note testId="mongo-export-stopped">
      The export was stopped after {countOf(documents, 'document')}. No file was written.
    </Note>
  ) : (
    <Note tone="error" testId="mongo-export-failed">
      The export failed after {countOf(documents, 'document')}, and no file was written: {message}
    </Note>
  );
}
