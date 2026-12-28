// ──────────────────────────────────────────────
// useDocumentColumns.ts: the columns of the documents table as the user arranges them: hidden, frozen, sorted, and an object
// shown by its fields.
// ──────────────────────────────────────────────

import { useMemo, type Dispatch } from 'react';
import { setHiddenColumns, useHiddenColumns } from '@host/renderer/gridColumns';
import type { MenuItem } from '@host/renderer/ui';
import { columnKey, type DocumentColumn } from '@ext/dialect-mongodb/shared/documentPage';
import { shellKey } from '@ext/dialect-mongodb/shared/mongoShellText';
import { databaseSort, type DocumentsAction, type DocumentsState } from './documentsState';
import { runQuery } from './runQuery';

const NO_COLUMNS: readonly string[] = [];
const DIRECTIONS = [
  { direction: 'ASC', label: 'Sort Ascending', icon: '↑', order: 1 },
  { direction: 'DESC', label: 'Sort Descending', icon: '↓', order: -1 }
] as const;

interface DocumentColumnsParams {
  /** What the hidden columns are remembered under. */
  readonly tableKey: string;
  readonly state: DocumentsState;
  readonly dispatch: Dispatch<DocumentsAction>;
  readonly columns: ReadonlyMap<string, DocumentColumn>;
  readonly isConnected: boolean;
}

export function useDocumentColumns({
  tableKey,
  state,
  dispatch,
  columns,
  isConnected
}: DocumentColumnsParams) {
  const { expanded, frozenColumn, localSort, query } = state;
  const hidden = useHiddenColumns(tableKey) ?? NO_COLUMNS;
  const hiddenColumns = useMemo(() => new Set(hidden), [hidden]);
  const setHidden = (names: readonly string[]) => setHiddenColumns(tableKey, [...new Set(names)]);
  const columnItems = (column: DocumentColumn): MenuItem[] => {
    const { name, path, type } = column;
    const isObject = type === 'object' || type === 'mixed';
    const parent = path.slice(0, -1);
    return [
      frozenColumn === name
        ? { label: 'Unfreeze Columns', onClick: () => dispatch({ type: 'freeze' }) }
        : {
            label: 'Freeze up to This Column',
            onClick: () => dispatch({ type: 'freeze', column: name })
          },
      { label: 'Hide Column', onClick: () => setHidden([...hidden, name]) },
      ...(isObject && !expanded.includes(columnKey(path))
        ? [
            {
              label: 'Show Its Fields as Columns',
              onClick: () => dispatch({ type: 'toggleExpanded', column: columnKey(path) })
            }
          ]
        : []),
      ...(parent.length > 0
        ? [
            {
              label: `Show "${parent.join('.')}" as One Column`,
              onClick: () => dispatch({ type: 'toggleExpanded', column: columnKey(parent) })
            }
          ]
        : [])
    ];
  };

  const serverSort = databaseSort(query);
  const currentSort = localSort ?? serverSort;
  const sortedColumn =
    currentSort && [...columns.values()].find(({ path }) => isSamePath(path, currentSort.path));
  const clearSort = () => {
    if (localSort) dispatch({ type: 'sortLocally' });
    else void runQuery(state, dispatch, { sort: '' });
  };
  const sortItems = ({ path }: DocumentColumn): MenuItem[] => [
    ...DIRECTIONS.map(({ direction, label, icon, order: sign }): MenuItem => ({
      label,
      icon,
      children: [
        {
          label: 'Loaded Documents',
          onClick: () => dispatch({ type: 'sortLocally', sort: { path, direction } })
        },
        {
          label: 'All Documents, on the Server',
          disabled: !isConnected,
          onClick: () =>
            void runQuery(state, dispatch, { sort: `{ ${shellKey(path.join('.'))}: ${sign} }` })
        }
      ]
    })),
    ...(currentSort && isSamePath(currentSort.path, path)
      ? [{ label: 'Clear Sort', icon: '✕', onClick: clearSort }]
      : [])
  ];

  return {
    hiddenColumns,
    columnItems,
    sortItems,
    /** As the grid takes it; null for an order no column shows. */
    activeSort:
      currentSort && sortedColumn
        ? {
            column: sortedColumn.name,
            direction: currentSort.direction,
            type: localSort ? ('local' as const) : ('database' as const)
          }
        : null,
    gridColumns: {
      hiddenColumns,
      onToggleColumn: (name: string) =>
        setHidden(
          hiddenColumns.has(name) ? hidden.filter(other => other !== name) : [...hidden, name]
        ),
      onShowAllColumns: () => setHidden(hidden.filter(name => !columns.has(name))),
      onHideAllColumns: () =>
        setHidden([...hidden, ...[...columns.keys()].filter(name => name !== '_id')])
    }
  };
}

function isSamePath(left: readonly string[], right: readonly string[]): boolean {
  return left.join('.') === right.join('.');
}
