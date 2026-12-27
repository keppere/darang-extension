// ──────────────────────────────────────────────
// The key table: a row per key in the app's own grid, with its column menu, sort menu and footer.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useState, type MouseEvent, type RefObject } from 'react';
import { Trash2 } from 'lucide-react';
import { AbcGrid, type AbcGridRef } from '@host/renderer/grid';
import { setHiddenColumns, useHiddenColumns } from '@host/renderer/gridColumns';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';
import type { RedisKeyDraftRecord } from '../detail/redisDrafts.store';
import { RedisTypeIcon } from '../redisKeyTypes';
import { IDLE_COLUMN, KEY_COLUMN, type RedisKeyRow } from './keyColumns';
import {
  KEY_EDITABILITY,
  columnsOf,
  footerText,
  gridFields,
  gridRowId,
  gridRows,
  keyTone,
  localOrder,
  withDrafts
} from './keyListRows';
import { RedisKeysEmpty } from './RedisKeysEmpty';
import {
  hasMoreKeys,
  type RedisKeyListAction,
  type RedisKeyListState,
  type RedisKeySort
} from './redisKeyListReducer';

const GRID_KEY = 'redis-keys';
const NO_COLUMNS: readonly string[] = [IDLE_COLUMN];
/** Most reads are over before anybody could press Stop. */
const STOP_AFTER_MS = 500;

/** True once `isRunning` has lasted a moment. */
function useIsSlow(isRunning: boolean): boolean {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    if (!isRunning) return;
    const timer = setTimeout(() => setIsSlow(true), STOP_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setIsSlow(false);
    };
  }, [isRunning]);
  return isRunning && isSlow;
}

function useColumnMenu(columns: readonly { name: string }[]) {
  const hidden = useHiddenColumns(GRID_KEY) ?? NO_COLUMNS;
  const names = columns.map(({ name }) => name);
  // The key is what a row is about: it always shows.
  const hiddenColumns = new Set(hidden.filter(name => name !== KEY_COLUMN));
  return {
    hiddenColumns,
    onToggleColumn(name: string) {
      if (name === KEY_COLUMN) return;
      setHiddenColumns(
        GRID_KEY,
        hidden.includes(name) ? hidden.filter(other => other !== name) : [...hidden, name]
      );
    },
    onShowAllColumns: () =>
      setHiddenColumns(
        GRID_KEY,
        hidden.filter(name => !names.includes(name))
      ),
    onHideAllColumns: () =>
      setHiddenColumns(GRID_KEY, [
        ...new Set([...hidden, ...names.filter(name => name !== KEY_COLUMN)])
      ])
  };
}

interface OpenMenu {
  readonly x: number;
  readonly y: number;
  readonly items: MenuItem[];
}

export interface RedisKeyRowActions {
  readonly onOpen: (row: RedisKeyRow) => void;
  readonly onOpenInTab: (row: RedisKeyRow) => void;
  readonly onCopyName: (row: RedisKeyRow) => void;
  /** Absent on a read-only connection. */
  readonly onDelete?: (rows: readonly RedisKeyRow[]) => void;
}

interface RedisKeysTableProps extends RedisKeyRowActions {
  readonly gridRef: RefObject<AbcGridRef | null>;
  readonly state: RedisKeyListState;
  readonly dispatch: (action: RedisKeyListAction) => void;
  /** Unsaved changes, by the key's bytes. */
  readonly drafts: ReadonlyMap<string, RedisKeyDraftRecord>;
  /** One row became the selection. */
  readonly onSelect: (row: RedisKeyRow) => void;
}

export function RedisKeysTable({
  gridRef,
  state,
  dispatch,
  drafts,
  onSelect,
  onOpen,
  onOpenInTab,
  onCopyName,
  onDelete
}: RedisKeysTableProps) {
  const { rows, shown, request } = state;
  const { search, sort } = shown;
  const columns = useMemo(() => columnsOf(search), [search]);
  const fields = useMemo(() => gridFields(columns), [columns]);
  const texts = useMemo(() => gridRows(rows, columns), [rows, columns]);
  const drawn = useMemo(() => withDrafts(texts, columns, drafts), [texts, columns, drafts]);
  const order = useMemo(() => localOrder({ rows, shown }, columns), [rows, shown, columns]);
  const { hiddenColumns, ...columnMenu } = useColumnMenu(columns);
  const visibleFields = fields.filter(({ name }) => !hiddenColumns.has(name));
  const widths = useMemo(
    () => Object.fromEntries(columns.map(({ name, width }) => [name, width])),
    [columns]
  );
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const isSlow = useIsSlow(request !== null);

  const rowAt = useCallback((index: number) => rows[order ? order[index] : index], [rows, order]);
  const cellIcon = useCallback(
    (index: number, column: string) => {
      const type = column === KEY_COLUMN ? rowAt(index)?.details.type : undefined;
      return type ? <RedisTypeIcon type={type} /> : null;
    },
    [rowAt]
  );

  // A click on a header selects its column: that picks no keys, least of all to delete.
  const handleSelection = (indices: number[], isColumnSelection: boolean) => {
    if (isColumnSelection) {
      setSelected([]);
      return;
    }
    const selection = indices.flatMap(index => rowAt(index) ?? []);
    const keys = selection.map(({ key }) => key.bytes);
    // Rows that come or go move the selection with its key: only another key is a choice of the user.
    const isAnotherKey = keys.length === 1 && (selected.length !== 1 || selected[0] !== keys[0]);
    setSelected(keys);
    if (isAnotherKey) onSelect(selection[0]);
  };
  const isSelected = new Set(selected);
  const selectedRows = rows.filter(({ key }) => isSelected.has(key.bytes));

  const openSortMenu = (column: string, x: number, y: number) => {
    const { serverSort } = columns.find(({ name }) => name === column) ?? {};
    const sortBy = (next: RedisKeySort | null) => dispatch({ type: 'sort', sort: next });
    const items = (['ASC', 'DESC'] as const).map((direction): MenuItem => {
      const label = `Sort ${direction}`;
      const icon = direction === 'ASC' ? '↑' : '↓';
      const sortLocally = () => sortBy({ column, direction, type: 'local' });
      if (!serverSort) return { label, icon, onClick: sortLocally };
      const sortInDatabase = () => sortBy({ column, direction, type: 'database' });
      return {
        label,
        icon,
        children: [
          { label: 'Local', onClick: sortLocally },
          { label: 'Database', onClick: sortInDatabase }
        ]
      };
    });
    if (sort?.column === column) {
      items.push(
        { divider: true, label: '' },
        { label: 'Clear Sort', icon: '✕', onClick: () => sortBy(null) }
      );
    }
    setMenu({ x, y, items });
  };

  const openRowMenu = (
    index: number,
    _column: string | null,
    _selectedIndices: number[],
    event: MouseEvent
  ) => {
    event.preventDefault();
    const row = rowAt(index);
    if (!row) return;
    const targets = isSelected.has(row.key.bytes) ? selectedRows : [row];
    const items: MenuItem[] = [
      { label: 'Open', onClick: () => onOpen(row) },
      { label: 'Open in a tab', onClick: () => onOpenInTab(row) },
      { label: 'Copy name', onClick: () => onCopyName(row) }
    ];
    if (onDelete) {
      const label = targets.length === 1 ? 'Delete key' : `Delete ${targets.length} keys`;
      items.push(
        { divider: true, label: '' },
        { label, danger: true, onClick: () => onDelete(targets) }
      );
    }
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  const openRow = (index: number) => {
    const row = rowAt(index);
    if (row) onOpen(row);
  };

  const isEmpty = rows.length === 0 && !request && !state.error;
  return (
    <div className="relative min-h-0 flex-1">
      <AbcGrid
        ref={gridRef}
        fields={visibleFields}
        allFields={fields.filter(({ hidden }) => !hidden)}
        rows={drawn.rows}
        rowOrder={order}
        rowKey={gridRowId}
        tableKey={`${GRID_KEY}:${search.mode === 'content' ? search.index : 'name'}`}
        initialColumnWidths={widths}
        hideColumnTypes
        hiddenColumns={hiddenColumns}
        {...columnMenu}
        editabilityContext={KEY_EDITABILITY}
        pendingEdits={drawn.edits}
        pendingDeletes={[]}
        pendingInserts={[]}
        cellIcon={cellIcon}
        statusTone={keyTone}
        sortConfig={sort}
        onHeaderMenuClick={openSortMenu}
        onEditCell={openRow}
        onRowHeaderDoubleClick={openRow}
        onSelectedRowsChange={handleSelection}
        onCellContextMenu={openRowMenu}
        onCellValueChanged={() => undefined}
        onPendingInsertCellChange={() => undefined}
        hasMore={hasMoreKeys(state) || (rows.length === 0 && request !== null)}
        isLoadingMore={request !== null}
        onLoadMore={() => dispatch({ type: 'loadMore' })}
        isRunning={request !== null}
        executionTimeMs={state.elapsedMs}
        onRefresh={() => dispatch({ type: 'refresh' })}
        refreshTitle="Refresh"
        footerText={footerText(state)}
        footerActions={
          <>
            {isSlow && (
              <Button
                size="sm"
                variant="ghost"
                data-testid="redis-keys-stop"
                onClick={() => dispatch({ type: 'stop' })}
              >
                Stop
              </Button>
            )}
            {onDelete && selectedRows.length > 1 && (
              <>
                <span className="text-text-secondary">{selectedRows.length} selected</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-error!"
                  icon={<Trash2 size={12} />}
                  data-testid="redis-keys-delete-selected"
                  onClick={() => onDelete(selectedRows)}
                >
                  Delete
                </Button>
              </>
            )}
          </>
        }
      />
      {isEmpty && (
        <RedisKeysEmpty
          search={search}
          isStopped={hasMoreKeys(state)}
          onSearch={next => dispatch({ type: 'search', search: next })}
        />
      )}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
