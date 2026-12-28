import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { Download } from 'lucide-react';
import { AbcGrid, type AbcGridRef, type GridTextEditor } from '@host/renderer/grid';
import { ContextMenu, type MenuItem } from '@host/renderer/ui';
import { formatCellText } from '@ext/dialect-mongodb/shared/cellEdit';
import type { DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { documentsGrid, sortedPlaces, unloadedNote } from './documentsGrid';
import type { DocumentsAction, DocumentsState } from './documentsState';
import type { StubLoading } from './StubRow';
import { useDocumentColumns } from './useDocumentColumns';
import type { DocumentEditing } from './useDocumentEditing';

const NO_INSERTS: [] = [];
const NOOP = () => undefined;
export interface DocumentsTableProps {
  /** What the column widths and hidden columns are remembered under. */
  readonly tableKey: string;
  readonly state: DocumentsState;
  readonly dispatch: Dispatch<DocumentsAction>;
  readonly editing: DocumentEditing;
  readonly stubLoading: StubLoading;
  readonly footerText: string;
  readonly footerActions: ReactNode;
  /** The user went to another row. */
  readonly onSelect: (row: DocumentRow) => void;
  readonly onOpen: (row: DocumentRow) => void;
}

export function DocumentsTable({
  tableKey,
  state,
  dispatch,
  editing,
  stubLoading,
  footerText,
  footerActions,
  onSelect,
  onOpen
}: DocumentsTableProps) {
  const { rows, openValue, commitValue } = editing;
  const { page, load, expanded, frozenColumn, localSort } = state;
  const { isConnected } = stubLoading;
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] }>();
  const selected = useRef<readonly number[]>([]);
  const gridRef = useRef<AbcGridRef>(null);
  const shownQuery = page?.query;
  // Another query has other documents: they are read from the first one, not from where the last ones were left.
  useEffect(() => gridRef.current?.scrollToCell(0, 0), [shownQuery]);
  const grid = useMemo(() => documentsGrid(rows, expanded), [rows, expanded]);
  const order = useMemo(() => sortedPlaces(rows, localSort), [rows, localSort]);
  const { hiddenColumns, activeSort, columnItems, sortItems, gridColumns } = useDocumentColumns({
    tableKey,
    state,
    dispatch,
    columns: grid.columns,
    isConnected
  });
  const shownFields = grid.fields.filter(({ name }) => !hiddenColumns.has(name));
  const frozenAt = shownFields.findIndex(({ name }) => name === frozenColumn);

  const rowAt = useCallback(
    (index: number): DocumentRow | undefined => rows[order ? order[index] : index],
    [rows, order]
  );
  const rowsAt = (indices: readonly number[]) => indices.flatMap(index => rowAt(index) ?? []);

  const { at: loadingAt } = stubLoading;
  const loadStub = useCallback(
    (row: DocumentRow) => {
      if (isConnected && row.at !== undefined && loadingAt === undefined) {
        dispatch({ type: 'readStub', at: row.at });
      }
    },
    [dispatch, isConnected, loadingAt]
  );
  const textEditor: GridTextEditor = {
    open: (index, name) => {
      const row = rowAt(index);
      const column = grid.columns.get(name);
      if (!row || !column) return null;
      if (row.document.kind === 'stub') loadStub(row);
      const value = openValue(row, column.path, column.kind);
      if (!value) return null;
      const { text, typeName, isShellText, choices, isReadOnly } = value;
      const language = isShellText ? 'code' : 'text';
      return { text, type: typeName, language, choices, isReadOnly };
    },
    commit: (index, name, text) => {
      const row = rowAt(index);
      const column = grid.columns.get(name);
      if (!row || !column) return 'This document is no longer in the list.';
      return commitValue(row, column.path, text, column.kind);
    },
    format: formatCellText
  };
  const isNewRow = useCallback((index: number) => rowAt(index)?.mark === 'new', [rowAt]);
  const rowAction = useCallback(
    (index: number) => {
      const row = rowAt(index);
      if (row?.document.kind !== 'stub') return null;
      return {
        label: `Load This Document (${unloadedNote(row)})`,
        icon: <Download size={12} />,
        onClick: () => loadStub(row)
      };
    },
    [rowAt, loadStub]
  );

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Delete') return;
    const toDelete = rowsAt(selected.current);
    if (toDelete.length === 0) return;
    event.preventDefault();
    editing.deleteDocuments(toDelete);
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="mongo-documents-table"
      onKeyDown={handleKeyDown}
    >
      <AbcGrid
        ref={gridRef}
        tableKey={tableKey}
        fields={grid.fieldsWith(shownFields)}
        allFields={grid.fields}
        rows={grid.rows}
        rowOrder={order}
        rowKey={grid.rowKey}
        initialColumnWidths={grid.widths}
        frozenColumnCount={frozenAt + 1}
        {...gridColumns}
        sortConfig={activeSort}
        onHeaderMenuClick={(name, x, y) => {
          const column = grid.columns.get(name);
          if (!column) return;
          setMenu({
            x,
            y,
            items: [...sortItems(column), { divider: true }, ...columnItems(column)]
          });
        }}
        pendingEdits={grid.edits}
        pendingDeletes={grid.deletes}
        pendingInserts={NO_INSERTS}
        isNewRow={isNewRow}
        rowAction={rowAction}
        editabilityContext={grid.context}
        textEditor={textEditor}
        onCellValueChanged={NOOP}
        onPendingInsertCellChange={NOOP}
        onRowHeaderDoubleClick={index => {
          const row = rowAt(index);
          if (row) onOpen(row);
        }}
        onSelectedRowsChange={(indices, isColumn) => {
          // A click on a header selects its column: that picks no documents, least of all to delete.
          selected.current = isColumn ? [] : indices;
          const [row] = isColumn ? [] : rowsAt(indices);
          if (row && indices.length === 1) onSelect(row);
        }}
        onCellContextMenu={(index, name, indices, event) => {
          event.preventDefault();
          const row = rowAt(index);
          if (!row) return;
          const column = name === null ? undefined : grid.columns.get(name);
          const others = indices.includes(index) ? indices.filter(other => other !== index) : [];
          editing.showMenu({
            x: event.clientX,
            y: event.clientY,
            rows: [row, ...rowsAt(others)],
            path: column?.path,
            moreItems: column && columnItems(column)
          });
        }}
        hasMore={page?.next !== undefined && isConnected}
        isLoadingMore={load.kind === 'loading'}
        onLoadMore={() => dispatch({ type: 'loadMore' })}
        isRunning={isConnected && load.kind === 'loading'}
        executionTimeMs={page && Math.round(page.elapsedMs)}
        onRefresh={isConnected ? () => dispatch({ type: 'refresh' }) : undefined}
        refreshTitle="Refresh"
        footerText={footerText}
        footerActions={footerActions}
      />
      {menu && <ContextMenu {...menu} onClose={() => setMenu(undefined)} />}
    </div>
  );
}
