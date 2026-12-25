import { useMemo, useRef, type KeyboardEvent } from 'react';
import { AbcGrid } from '@host/renderer/grid';
import { documentTable } from '@ext/dialect-mongodb/shared/documentPage';
import { isChangedAt, type DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import type { CellEdit, EditabilityContext, FieldInfo, RowDelete } from '@shared/types/query.types';
import { StubRow, type StubLoading } from './StubRow';
import type { DocumentEditing } from './useDocumentEditing';

const NO_INSERTS: [] = [];
const NOOP = () => undefined;

const MIN_WIDTH = 100;
const MAX_WIDTH = 320;

/** The grid reads a type's name for how to draw a cell: `TIMESTAMP` is a SQL date there. */
const GRID_TYPES: Readonly<Record<string, string>> = { timestamp: 'BSON time' };

/** The grid finds rows by table and key; every field here is of this one. */
const GRID_TABLE = 'documents';

export interface DocumentsTableProps {
  /** What the column widths are remembered under. */
  readonly tableKey: string;
  readonly editing: DocumentEditing;
  readonly stubLoading: StubLoading;
}

export function DocumentsTable({ tableKey, editing, stubLoading }: DocumentsTableProps) {
  const { rows } = editing;
  const selected = useRef<readonly number[]>([]);
  const grid = useMemo(() => gridOf(rows), [rows]);
  const hasStubs = rows.some(({ document }) => document.kind !== 'document');

  const rowsAt = (indices: readonly number[]) =>
    indices.flatMap(index => (index in rows ? [rows[index]] : []));
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Delete') return;
    const toDelete = rowsAt(selected.current);
    if (toDelete.length === 0) return;
    event.preventDefault();
    editing.deleteDocuments(toDelete);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mongo-documents-table">
      {hasStubs && (
        <div className="border-border-subtle max-h-32 shrink-0 overflow-y-auto border-b">
          {rows.map(
            row =>
              row.document.kind !== 'document' && (
                <StubRow
                  key={row.id}
                  row={row}
                  document={row.document}
                  loading={stubLoading}
                  editing={editing}
                />
              )
          )}
        </div>
      )}
      <div className="min-h-0 flex-1" onKeyDown={handleKeyDown}>
        <AbcGrid
          tableKey={tableKey}
          fields={grid.fields}
          rows={grid.rows}
          rowKey={grid.rowKey}
          initialColumnWidths={grid.widths}
          frozenColumnCount={grid.fields[0]?.isPrimaryKey ? 1 : 0}
          pendingEdits={grid.edits}
          pendingDeletes={grid.deletes}
          pendingInserts={NO_INSERTS}
          editabilityContext={grid.context}
          onCellValueChanged={NOOP}
          onPendingInsertCellChange={NOOP}
          onEditCell={(index, name) => {
            const [row] = rowsAt([index]);
            if (row) editing.editValue(row, [name]);
          }}
          onSelectedRowsChange={indices => {
            selected.current = indices;
          }}
          onCellContextMenu={(index, name, indices, event) => {
            event.preventDefault();
            const [row] = rowsAt([index]);
            if (!row) return;
            const others = indices.includes(index) ? indices.filter(other => other !== index) : [];
            editing.showMenu({
              x: event.clientX,
              y: event.clientY,
              rows: [row, ...rowsAt(others)],
              path: name === null ? undefined : [name]
            });
          }}
        />
      </div>
    </div>
  );
}

/** The document's own id where it has one, so that a selection stays with its documents. */
function gridRowId(row: DocumentRow): string {
  return row.subject?.id ?? row.id;
}

/** The page as the grid takes it. Each row's id is a column that is not shown: the grid marks changes by it. */
function gridOf(rows: readonly DocumentRow[]) {
  const table = documentTable(rows.map(row => row.document));
  const names = table.columns.map(({ name }) => name);
  let keyName = 'row';
  while (names.includes(keyName)) keyName += '_';
  const columns = table.columns.map(({ name, type }): FieldInfo => ({
    name,
    type: GRID_TYPES[type] ?? type,
    nullable: true,
    isPrimaryKey: name === '_id',
    orgName: name,
    orgTable: GRID_TABLE,
    // Of a view too: only then does Enter reach `editValue`, which says why the value cannot be edited.
    isEditable: true
  }));
  const key: FieldInfo = {
    name: keyName,
    type: '',
    nullable: false,
    orgName: keyName,
    orgTable: GRID_TABLE,
    hidden: true
  };
  const context: EditabilityContext = {
    canEdit: true,
    canInsert: false,
    isJoinQuery: false,
    tables: { [GRID_TABLE]: { database: '', pkColumns: [keyName], pkInResult: true } }
  };
  const widths = table.columns.map(({ name, type }): [string, number] => {
    const lengths = table.rows.map(row => String(row[name] ?? '').length);
    const longest = Math.max(name.length + 4, type.length + 4, ...lengths);
    return [name, Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * 8 + 28))];
  });
  table.rows.forEach((row, at) => {
    row[keyName] = gridRowId(rows[at]);
  });
  return {
    fields: [...columns, key],
    rows: table.rows,
    widths: Object.fromEntries(widths),
    rowKey: (row: Record<string, unknown>) => String(row[keyName]),
    context,
    ...gridChanges(rows, names, keyName)
  };
}

function gridChanges(rows: readonly DocumentRow[], names: readonly string[], keyName: string) {
  const deleteOf = (row: DocumentRow): RowDelete => ({
    rowKey: JSON.stringify({ [keyName]: gridRowId(row) }),
    orgTable: GRID_TABLE,
    database: '',
    pkValues: {}
  });
  const edits = rows.flatMap((row): CellEdit[] => {
    const changed = row.staged ? names.filter(name => isChangedAt(row, [name])) : [];
    return changed.map(name => ({
      ...deleteOf(row),
      field: name,
      orgName: name,
      originalValue: undefined,
      newValue: undefined
    }));
  });
  return { edits, deletes: rows.filter(row => row.mark === 'deleted').map(deleteOf) };
}
