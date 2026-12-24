import { useMemo } from 'react';
import { AbcGrid } from '@host/renderer/grid';
import { documentTable, type ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import type { FieldInfo } from '@shared/types/query.types';
import { StubRow, type StubLoading } from './StubRow';

const NO_CHANGES: [] = [];
const NOOP = () => undefined;

const MIN_WIDTH = 100;
const MAX_WIDTH = 320;

/** The grid reads a type's name for how to draw a cell: `TIMESTAMP` is a SQL date there. */
const GRID_TYPES: Readonly<Record<string, string>> = { timestamp: 'BSON time' };

export interface DocumentsTableProps {
  /** What the column widths are remembered under. */
  readonly tableKey: string;
  readonly documents: readonly ShownDocument[];
  readonly stubLoading: StubLoading;
}

export function DocumentsTable({ tableKey, documents, stubLoading }: DocumentsTableProps) {
  const { fields, rows, widths } = useMemo(() => {
    const table = documentTable(documents);
    const columns: FieldInfo[] = table.columns.map(({ name, type }) => ({
      name,
      type: GRID_TYPES[type] ?? type,
      nullable: true,
      isPrimaryKey: name === '_id'
    }));
    const columnWidths = table.columns.map(({ name, type }): [string, number] => {
      const lengths = table.rows.map(row => String(row[name] ?? '').length);
      const longest = Math.max(name.length + 4, type.length + 4, ...lengths);
      return [name, Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * 8 + 28))];
    });
    return { fields: columns, rows: table.rows, widths: Object.fromEntries(columnWidths) };
  }, [documents]);
  const hasStubs = documents.some(document => document.kind !== 'document');

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mongo-documents-table">
      {hasStubs && (
        <div className="border-border-subtle max-h-32 shrink-0 overflow-y-auto border-b">
          {documents.map(
            (document, at) =>
              document.kind !== 'document' && (
                <StubRow key={at} document={document} at={at} loading={stubLoading} />
              )
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <AbcGrid
          tableKey={tableKey}
          fields={fields}
          rows={rows}
          initialColumnWidths={widths}
          frozenColumnCount={fields[0]?.isPrimaryKey ? 1 : 0}
          pendingEdits={NO_CHANGES}
          pendingDeletes={NO_CHANGES}
          pendingInserts={NO_CHANGES}
          editabilityContext={null}
          onCellValueChanged={NOOP}
          onPendingInsertCellChange={NOOP}
          onCellContextMenu={NOOP}
        />
      </div>
    </div>
  );
}
