import type { KubeCell, KubeObjectRef, KubeTableResult } from '@ext/kubernetes/shared/types';

/** What one cluster answered to "list this kind". */
export interface ClusterList {
  clusterId: string;
  clusterName: string;
  table?: KubeTableResult;
  /** Why there is no table: a refusal, an unapproved plugin, a cluster that does not serve the kind. */
  error?: string;
}

export interface MergedRow {
  clusterId: string;
  clusterName: string;
  ref: KubeObjectRef;
  /** By column name. */
  cells: Record<string, KubeCell>;
}

export interface MergedList {
  /** The union of the clusters' columns, in the order they were first seen. */
  columns: string[];
  rows: MergedRow[];
  /** Clusters that answered, and how many rows each gave. */
  answered: Array<{ clusterId: string; clusterName: string; count: number; more: boolean }>;
  failed: Array<{ clusterId: string; clusterName: string; error: string }>;
}

/**
 * One list out of several clusters' lists of the same kind. Printer columns differ between versions (and between
 * versions of a custom resource), so columns are joined by name and a cluster without one leaves it empty.
 * Wide columns (`-o wide`) are left out: they are the first to differ.
 */
export function mergeLists(lists: ClusterList[]): MergedList {
  const columns: string[] = [];
  const rows: MergedRow[] = [];
  const answered: MergedList['answered'] = [];
  const failed: MergedList['failed'] = [];
  for (const list of lists) {
    if (!list.table) {
      failed.push({
        clusterId: list.clusterId,
        clusterName: list.clusterName,
        error: list.error ?? 'No answer.'
      });
      continue;
    }
    const names = list.table.columns.map(c => c.name);
    list.table.columns.forEach(column => {
      if (column.priority === 0 && !columns.includes(column.name)) columns.push(column.name);
    });
    list.table.rows.forEach((row, index) => {
      const cells: Record<string, KubeCell> = {};
      names.forEach((name, i) => {
        cells[name] = row[i] ?? null;
      });
      rows.push({
        clusterId: list.clusterId,
        clusterName: list.clusterName,
        ref: list.table!.refs[index],
        cells
      });
    });
    answered.push({
      clusterId: list.clusterId,
      clusterName: list.clusterName,
      count: list.table.rows.length,
      more: !!list.table.continue
    });
  }
  return { columns, rows, answered, failed };
}

const text = (cell: KubeCell | undefined) =>
  cell === null || cell === undefined ? '' : String(cell);

/** Rows that contain every word of the filter in any cell (or the cluster's name). */
export function filterMerged(rows: MergedRow[], filter: string): MergedRow[] {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return rows;
  return rows.filter(row => {
    const haystack = [row.clusterName, ...Object.values(row.cells).map(text)]
      .join(' ')
      .toLowerCase();
    return terms.every(t => haystack.includes(t));
  });
}

/** Rows ordered by one column (numbers as numbers), or by cluster; stable. */
export function sortMerged(
  rows: MergedRow[],
  by: string | 'cluster',
  direction: 'asc' | 'desc'
): MergedRow[] {
  const sign = direction === 'asc' ? 1 : -1;
  const value = (row: MergedRow) => (by === 'cluster' ? row.clusterName : row.cells[by]);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const x = value(a.row);
      const y = value(b.row);
      const nx = typeof x === 'number';
      const ny = typeof y === 'number';
      let order: number;
      if (nx && ny) order = (x as number) - (y as number);
      else order = text(x).localeCompare(text(y), undefined, { numeric: true });
      return order * sign || a.index - b.index;
    })
    .map(({ row }) => row);
}

/**
 * The clusters "List in all clusters" starts on: the ones named when the tab was opened, else every cluster that is connected now,
 * always including the one it was opened from (the picker adds or drops any of them afterwards).
 */
export function initialMultiListClusters(
  named: readonly string[] | undefined,
  clusters: ReadonlyArray<{ id: string }>,
  connections: Readonly<Record<string, { state: string } | undefined>>,
  anchor: string
): string[] {
  if (named?.length) return [...named];
  const connected = clusters.filter(c => connections[c.id]?.state === 'connected').map(c => c.id);
  return !anchor || connected.includes(anchor) ? connected : [anchor, ...connected];
}
