import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AbcGrid, heightFor, type GridCellText } from '@host/renderer/grid';
import { setHiddenColumns, useHiddenColumns } from '@host/renderer/gridColumns';
import { ContextMenu, type MenuItem } from '@host/renderer/ui';
import { gridModel, type RowMark } from './gridModel';
import {
  columnField,
  filterRows,
  rowCells,
  sortedOrder,
  type MongoColumn,
  type RowSort
} from './mongoTableRows';

const NUMBERS_WIDTH = 60;
const SCROLLBAR = 14;
const NO_COLUMNS: readonly string[] = [];
const NO_INSERTS: [] = [];
const NOOP = () => undefined;
const NO_MARK = () => undefined;

export interface RowAction {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
}

export interface MongoTableProps<T> {
  /** What its column widths and hidden columns are remembered under. */
  readonly tableKey: string;
  readonly testId: string;
  readonly rows: readonly T[];
  readonly rowId: (row: T) => string;
  readonly columns: readonly MongoColumn<T>[];
  readonly filter?: string;
  /** Lines that stand below the one they belong to stay in their order. */
  readonly isSortable?: boolean;
  /** One table of several on a page: as high as its rows, up to a dozen. */
  readonly isEmbedded?: boolean;
  /** A double click on a row's number, or on a cell that has no text of its own to edit. */
  readonly onOpen?: (row: T) => void;
  /** The user went to another row. */
  readonly onSelect?: (row: T) => void;
  readonly menuItems?: (row: T, column: string | undefined) => MenuItem[];
  readonly onDelete?: (row: T) => void;
  readonly rowAction?: (row: T) => RowAction | null;
  readonly cellIcon?: (row: T, column: string) => ReactNode;
  readonly isNew?: (row: T) => boolean;
  readonly markOf?: (row: T) => RowMark | undefined;
  /** Edits a cell where it stands; null where it cannot be edited. */
  readonly editor?: {
    readonly open: (row: T, column: string) => GridCellText | null;
    readonly commit: (row: T, column: string, text: string) => string | undefined;
  };
  readonly emptyText: string;
}

/** A list in the app's table: the columns can be hidden, sorted and resized, and each row has its menu and its details. */
export function MongoTable<T>({
  tableKey,
  testId,
  rows: allRows,
  rowId,
  columns,
  filter = '',
  isSortable = true,
  isEmbedded = false,
  onOpen,
  onSelect,
  menuItems,
  onDelete,
  rowAction,
  cellIcon,
  isNew,
  markOf = NO_MARK,
  editor,
  emptyText
}: MongoTableProps<T>) {
  const [sort, setSort] = useState<RowSort>();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] }>();
  const selected = useRef<T>(undefined);
  const hidden = useHiddenColumns(tableKey) ?? NO_COLUMNS;
  const hiddenColumns = useMemo(() => new Set(hidden), [hidden]);
  const rows = useMemo(() => filterRows(columns, allRows, filter), [columns, allRows, filter]);
  const order = useMemo(() => sortedOrder(columns, rows, sort), [columns, rows, sort]);
  const model = useMemo(
    () =>
      gridModel({
        fields: columns.map(columnField),
        rows: rows.map(row => rowCells(columns, row)),
        keys: rows.map(rowId),
        markOf: at => markOf(rows[at])
      }),
    [columns, rows, rowId, markOf]
  );
  const widths = useMemo(
    () =>
      Object.fromEntries(
        columns.map(({ name, extraWidth = 0 }) => [name, model.widths[name] + extraWidth])
      ),
    [columns, model]
  );
  const rowAt = useCallback(
    (index: number): T | undefined => rows[order ? order[index] : index],
    [rows, order]
  );
  const drawnAction = useCallback(
    (index: number) => {
      const row = rowAt(index);
      return row && rowAction ? rowAction(row) : null;
    },
    [rowAt, rowAction]
  );
  const drawnIcon = useCallback(
    (index: number, column: string) => {
      const row = rowAt(index);
      return row && cellIcon ? cellIcon(row, column) : null;
    },
    [rowAt, cellIcon]
  );
  const isNewRow = useCallback(
    (index: number) => {
      const row = rowAt(index);
      return row !== undefined && isNew !== undefined && isNew(row);
    },
    [rowAt, isNew]
  );
  const openAt = (index: number) => {
    const row = rowAt(index);
    if (row) onOpen?.(row);
  };
  const setHidden = (names: readonly string[]) => setHiddenColumns(tableKey, [...names]);

  const openColumnMenu = (name: string, x: number, y: number) => {
    const sortItem = (label: string, icon: string, direction: RowSort['direction']) => ({
      label,
      icon,
      onClick: () => setSort({ column: name, direction })
    });
    const items: MenuItem[] = [
      ...(isSortable
        ? [
            sortItem('Sort Ascending', '↑', 'ASC'),
            sortItem('Sort Descending', '↓', 'DESC'),
            ...(sort?.column === name
              ? [{ label: 'Clear Sort', icon: '✕', onClick: () => setSort(undefined) }]
              : []),
            { divider: true }
          ]
        : []),
      { label: 'Hide Column', onClick: () => setHidden([...hidden, name]) }
    ];
    setMenu({ x, y, items });
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Delete' || !onDelete || !selected.current) return;
    event.preventDefault();
    onDelete(selected.current);
  };

  const { ref: boxRef, height } = useEmbeddedBox(
    rows.length,
    columns
      .filter(({ name }) => !hiddenColumns.has(name))
      .reduce((sum, { name }) => sum + widths[name], NUMBERS_WIDTH)
  );

  if (rows.length === 0) {
    return (
      <p
        data-testid={`${testId}-empty`}
        className={`text-text-secondary m-0 text-xs ${isEmbedded ? '' : 'p-3'}`}
      >
        {allRows.length === 0 ? emptyText : 'Nothing matches the filter.'}
      </p>
    );
  }
  return (
    <div
      ref={boxRef}
      data-testid={testId}
      style={isEmbedded ? { height } : undefined}
      className={
        isEmbedded
          ? 'border-border overflow-hidden rounded-md border'
          : 'flex min-h-0 flex-1 flex-col'
      }
      onKeyDown={handleKeyDown}
    >
      <AbcGrid
        tableKey={tableKey}
        fields={model.fieldsWith(model.fields.filter(({ name }) => !hiddenColumns.has(name)))}
        allFields={model.fields}
        rows={model.rows}
        rowOrder={order}
        rowKey={model.rowKey}
        initialColumnWidths={widths}
        hideColumnTypes
        hideFooter
        embedded={isEmbedded}
        showsRowNumbers
        fillWidth={isEmbedded}
        hiddenColumns={hiddenColumns}
        onToggleColumn={name =>
          setHidden(
            hiddenColumns.has(name) ? hidden.filter(other => other !== name) : [...hidden, name]
          )
        }
        onShowAllColumns={() => setHidden([])}
        onHideAllColumns={() => setHidden(columns.slice(1).map(({ name }) => name))}
        sortConfig={sort ? { ...sort, type: 'local' } : null}
        onHeaderMenuClick={openColumnMenu}
        pendingEdits={model.edits}
        pendingDeletes={model.deletes}
        pendingInserts={NO_INSERTS}
        isNewRow={isNewRow}
        editabilityContext={model.context}
        statusTone={(text, name) =>
          columns.find(column => column.name === name)?.tone?.(text) ?? 'neutral'
        }
        cellIcon={drawnIcon}
        rowAction={drawnAction}
        textEditor={
          editor && {
            open: (index, column) => {
              const row = rowAt(index);
              const text = row ? editor.open(row, column) : null;
              if (row && !text) onOpen?.(row);
              return text;
            },
            commit: (index, column, text) => {
              const row = rowAt(index);
              return row ? editor.commit(row, column, text) : undefined;
            }
          }
        }
        onEditCell={editor ? undefined : openAt}
        onRowHeaderDoubleClick={openAt}
        onSelectedRowsChange={(indices, isColumn) => {
          const row = !isColumn && indices.length === 1 ? rowAt(indices[0]) : undefined;
          selected.current = row;
          if (row) onSelect?.(row);
        }}
        onCellContextMenu={(index, column, _indices, event) => {
          event.preventDefault();
          const row = rowAt(index);
          const items = [
            ...(onOpen && row ? [{ label: 'View Details', onClick: () => onOpen(row) }] : []),
            ...(row && menuItems ? menuItems(row, column ?? undefined) : [])
          ];
          if (items.length > 0) setMenu({ x: event.clientX, y: event.clientY, items });
        }}
        onCellValueChanged={NOOP}
        onPendingInsertCellChange={NOOP}
      />
      {menu && <ContextMenu {...menu} onClose={() => setMenu(undefined)} />}
    </div>
  );
}

/** As high as the rows, and the scrollbar that columns wider than the box bring. */
function useEmbeddedBox(rowCount: number, columnsWidth: number) {
  const [width, setWidth] = useState(0);
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([{ contentRect }]) => setWidth(contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const hasScrollbar = width > 0 && columnsWidth > width;
  return { ref, height: heightFor(rowCount) + (hasScrollbar ? SCROLLBAR : 0) };
}
