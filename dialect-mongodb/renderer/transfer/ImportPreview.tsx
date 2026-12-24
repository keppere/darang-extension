// What the start of the chosen file looks like: its format, which can be changed, its documents and their types.

import type { Dispatch } from 'react';
import { Checkbox, Input, SegmentedControl, Select } from '@host/renderer/ui';
import {
  CSV_TYPES,
  EMPTY_CELLS,
  type CsvColumn,
  type CsvType,
  type EmptyCells
} from '@ext/dialect-mongodb/shared/transfer/csvColumns';
import type {
  MongoImportPreview,
  PreviewField,
  PreviewRecord
} from '@ext/dialect-mongodb/shared/transfer/ops';
import { columnsProblem, type ImportAction, type ImportState } from './importState';
import { DELIMITERS, IMPORT_FORMATS, Note } from './TransferParts';

/** Every column is imported; only so many are drawn. */
const SHOWN_COLUMNS = 200;
const SHOWN_VALUES = 3;

const TYPE_LABELS: Readonly<Record<CsvType, string>> = {
  string: 'Text',
  int: 'Int (32 bits)',
  long: 'Long (64 bits)',
  double: 'Double',
  decimal: 'Decimal128',
  bool: 'Boolean',
  date: 'Date',
  objectId: 'ObjectId',
  json: 'JSON',
  skip: 'Leave out'
};
const TYPE_OPTIONS = CSV_TYPES.map(value => ({ value, label: TYPE_LABELS[value] }));

const EMPTY_LABELS: Readonly<Record<EmptyCells, string>> = {
  omit: 'No field',
  null: 'Null',
  text: 'Empty text'
};
const EMPTY_OPTIONS = EMPTY_CELLS.map(value => ({ value, label: EMPTY_LABELS[value] }));

interface PartProps {
  readonly state: ImportState;
  readonly dispatch: Dispatch<ImportAction>;
}

export function ImportPreview({ state, dispatch }: PartProps) {
  const { preview, isReading, previewFailure } = state;
  if (previewFailure !== undefined) {
    return (
      <Note tone="error" testId="mongo-import-preview-failed">
        The file could not be read: {previewFailure}
      </Note>
    );
  }
  if (!preview) return isReading ? <Note>Reading the start of the file…</Note> : null;
  return (
    <section
      className="flex flex-col gap-3"
      data-testid="mongo-import-preview"
      aria-busy={isReading}
    >
      <SegmentedControl
        size="sm"
        label="Format"
        value={preview.format}
        options={IMPORT_FORMATS}
        disabled={isReading}
        onChange={format => dispatch({ type: 'setFormat', format })}
      />
      {preview.csv ? (
        <CsvPreview state={state} csv={preview.csv} dispatch={dispatch} />
      ) : (
        <FieldTypes fields={preview.fields} />
      )}
      <Records records={preview.records} isCsv={preview.csv !== undefined} />
      {preview.problem !== undefined && (
        <Note tone="error" testId="mongo-import-file-problem">
          {preview.problem}
        </Note>
      )}
    </section>
  );
}

// ── Documents ──

function Records({
  records,
  isCsv
}: {
  readonly records: readonly PreviewRecord[];
  readonly isCsv: boolean;
}) {
  if (records.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-text-secondary m-0 text-xs font-medium">
        {isCsv ? 'Rows that cannot be read' : 'First documents'}
      </h3>
      <ol
        data-testid="mongo-import-records"
        className="border-border-subtle bg-bg-surface m-0 flex max-h-56 list-none flex-col gap-2 overflow-auto rounded border p-2"
      >
        {records.map((record, at) => (
          <li key={at} className="flex gap-3 text-xs">
            <span className="text-text-muted w-12 shrink-0 text-right">line {record.line}</span>
            {'text' in record ? (
              <pre className="text-text-primary m-0 min-w-0 font-mono break-words whitespace-pre-wrap select-text">
                {record.text}
              </pre>
            ) : (
              <span className="text-error min-w-0 break-words select-text">{record.problem}</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function FieldTypes({ fields }: { readonly fields: readonly PreviewField[] }) {
  if (fields.length === 0) return null;
  return (
    <div className="border-border-subtle max-h-48 overflow-auto rounded border">
      <table className="w-full border-collapse text-xs" data-testid="mongo-import-fields">
        <thead>
          <tr className="text-text-secondary bg-bg-surface text-left">
            <th className="px-2 py-1 font-medium">Field</th>
            <th className="px-2 py-1 font-medium">Types found</th>
          </tr>
        </thead>
        <tbody>
          {fields.map(({ path, types }) => (
            <tr key={path} className="border-border-subtle border-t">
              <td className="text-text-primary px-2 py-1 font-mono break-all">{path}</td>
              <td className="text-text-secondary px-2 py-1">{types}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── CSV ──

function CsvPreview({
  state,
  csv,
  dispatch
}: PartProps & { readonly csv: NonNullable<MongoImportPreview['csv']> }) {
  const { columns, emptyCells, isUnguarding, isReading } = state;
  const problem = columnsProblem(state);
  const examples = csv.rows.slice(0, SHOWN_VALUES);
  return (
    <>
      <div className="flex items-end gap-3">
        <Select
          size="sm"
          label="Separator"
          options={DELIMITERS}
          value={csv.delimiter}
          disabled={isReading}
          onChange={event => dispatch({ type: 'setDelimiter', delimiter: event.target.value })}
        />
        <Select
          size="sm"
          label="An empty cell is"
          options={EMPTY_OPTIONS}
          value={emptyCells}
          onChange={event =>
            dispatch({ type: 'setEmptyCells', emptyCells: event.target.value as EmptyCells })
          }
        />
        <Checkbox
          className="shrink-0 pb-1.5"
          label="Field names in the first row"
          checked={csv.hasHeader}
          disabled={isReading}
          onChange={event => dispatch({ type: 'setHeader', hasHeader: event.target.checked })}
        />
      </div>
      <Checkbox
        label="Take away the apostrophe in front of a formula ('=1+1), which an export adds"
        checked={isUnguarding}
        onChange={event => dispatch({ type: 'setUnguarding', isUnguarding: event.target.checked })}
      />
      <div className="border-border-subtle max-h-64 overflow-auto rounded border">
        <table className="w-full border-collapse text-xs" data-testid="mongo-import-columns">
          <thead>
            <tr className="text-text-secondary bg-bg-surface text-left">
              <th className="px-2 py-1 font-medium">Field</th>
              <th className="w-40 px-2 py-1 font-medium">Type</th>
              <th className="px-2 py-1 font-medium">First values</th>
            </tr>
          </thead>
          <tbody>
            {columns.slice(0, SHOWN_COLUMNS).map((column, at) => (
              <ColumnRow
                key={at}
                at={at}
                column={column}
                values={examples.map(cells => cells[at] ?? '')}
                dispatch={dispatch}
              />
            ))}
          </tbody>
        </table>
      </div>
      {columns.length > SHOWN_COLUMNS && (
        <Note>
          And {columns.length - SHOWN_COLUMNS} more columns, imported with the types found.
        </Note>
      )}
      {problem ? (
        <Note tone="error" testId="mongo-import-columns-problem">
          {problem}
        </Note>
      ) : (
        <Note>A dot in a name makes a document inside the document: address.city.</Note>
      )}
    </>
  );
}

function ColumnRow({
  at,
  column,
  values,
  dispatch
}: {
  readonly at: number;
  readonly column: CsvColumn;
  readonly values: readonly string[];
  readonly dispatch: Dispatch<ImportAction>;
}) {
  const change = (part: Partial<CsvColumn>) =>
    dispatch({ type: 'setColumn', at, column: { ...column, ...part } });
  return (
    <tr className="border-border-subtle border-t">
      <td className="px-2 py-1">
        <Input
          size="sm"
          className="font-mono!"
          aria-label={`Name of column ${at + 1}`}
          value={column.name}
          spellCheck={false}
          disabled={column.type === 'skip'}
          onChange={event => change({ name: event.target.value })}
        />
      </td>
      <td className="px-2 py-1">
        <Select
          size="sm"
          aria-label={`Type of column ${at + 1}`}
          options={TYPE_OPTIONS}
          value={column.type}
          onChange={event => change({ type: event.target.value as CsvType })}
        />
      </td>
      <td className="text-text-secondary max-w-60 truncate px-2 py-1 font-mono">
        {values.filter(value => value !== '').join(' · ')}
      </td>
    </tr>
  );
}
