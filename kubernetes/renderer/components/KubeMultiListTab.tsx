import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Button, Input, MultiSelectCombobox } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import { openKubeObject } from '../openKubeObject';
import type { KubeTab } from '../kubeTabs';
import {
  filterMerged,
  mergeLists,
  sortMerged,
  type ClusterList,
  type MergedList,
  initialMultiListClusters
} from '../multiList';
import { useScopedKubeClusters } from '../scopedClusters';
import { errorMessage } from '@shared/utils/errors';

const SHOWN_ROWS = 2_000;

/**
 * One kind of object across several clusters in one table, with a column for the cluster. Each cluster is asked on
 * its own (and connected if it is not yet), so one that is down, or that refuses, is a line in the strip above the
 * table and not the end of the view. Reading only: open a row to act on it in its own cluster.
 */
export function KubeMultiListTab({ tab }: { tab: KubeTab }) {
  const anchor = tab.kubeClusterId ?? '';
  const resource = tab.kubeToolArgs?.resource;
  const clusters = useScopedKubeClusters().filter(c => !c.decryptionRequired);
  // "List in all clusters" starts on every cluster that is connected now (and the one it was opened from); the picker adds or drops any.
  const [selected, setSelected] = useState<string[]>(() =>
    initialMultiListClusters(
      tab.kubeToolArgs?.clusterIds,
      clusters,
      useKubeStore.getState().connections,
      anchor
    )
  );
  const [merged, setMerged] = useState<MergedList | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<{ by: string; direction: 'asc' | 'desc' } | null>(null);

  const latest = useRef(0);
  const isReading = !!resource && selected.length > 0;
  // A new choice of clusters (or kind) starts a read, in the same render: nothing to read leaves an empty table.
  const [reloadIndex, setReloadIndex] = useState(0);
  const [readFor, setReadFor] = useState<{
    resource: typeof resource;
    selected: string[];
    reloadIndex: number;
  } | null>(null);
  if (
    readFor?.resource !== resource ||
    readFor?.selected !== selected ||
    readFor?.reloadIndex !== reloadIndex
  ) {
    setReadFor({ resource, selected, reloadIndex });
    if (isReading) setLoading(true);
    else {
      setMerged(null);
      setLoading(false);
    }
  }
  // The names are read when the read starts, not on every rename.
  const nameOf = useEffectEvent(
    (clusterId: string) => clusters.find(c => c.id === clusterId)?.name ?? clusterId
  );
  useEffect(() => {
    const mine = ++latest.current;
    if (!resource || selected.length === 0) return;
    void (async () => {
      const lists: ClusterList[] = await Promise.all(
        selected.map(async clusterId => {
          const clusterName = nameOf(clusterId);
          try {
            const table = await kubeApi.listResources({
              id: clusterId,
              key: resource,
              limit: 500
            });
            return { clusterId, clusterName, table };
          } catch (err) {
            return { clusterId, clusterName, error: errorMessage(err) };
          }
        })
      );
      if (mine !== latest.current) return;
      setMerged(mergeLists(lists));
      setLoading(false);
    })();
  }, [resource, selected, reloadIndex]);

  const rows = useMemo(() => {
    if (!merged) return [];
    const filtered = filterMerged(merged.rows, filter);
    return sort ? sortMerged(filtered, sort.by, sort.direction) : filtered;
  }, [merged, filter, sort]);

  const toggleSort = (by: string) =>
    setSort(s =>
      s?.by === by
        ? s.direction === 'asc'
          ? { by, direction: 'desc' }
          : null
        : { by, direction: 'asc' }
    );
  const mark = (by: string) => (sort?.by === by ? (sort.direction === 'asc' ? ' ▲' : ' ▼') : '');

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1">
        <div className="w-64 shrink-0">
          <MultiSelectCombobox
            options={clusters.map(c => ({ value: c.id, label: c.name }))}
            selectedValues={selected}
            onChange={setSelected}
            itemNoun="cluster"
            allLabel="All clusters"
            placeholder="Choose clusters…"
          />
        </div>
        <div className="w-56 min-w-0">
          <Input
            size="sm"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Filter rows…"
            aria-label="Filter rows"
            leftIcon={<Search size={12} />}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <Button size="sm" loading={loading} onClick={() => setReloadIndex(n => n + 1)}>
          Refresh
        </Button>
        {merged && (
          <span className="text-text-muted text-[11px]">
            {rows.length} of {merged.rows.length} rows
            {merged.answered.some(a => a.more) ? ' (first page of each cluster)' : ''}
          </span>
        )}
      </div>

      {merged && merged.failed.length > 0 && (
        <div className="border-border-subtle border-b px-3 py-1.5 text-xs">
          {merged.failed.map(f => (
            <div key={f.clusterId} className="text-warning">
              {f.clusterName}: {f.error}
            </div>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {merged && (
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="text-text-muted border-border sticky top-0 border-b text-left">
                <th
                  className="bg-bg-base cursor-pointer px-2 py-1 font-medium"
                  onClick={() => toggleSort('cluster')}
                >
                  Cluster{mark('cluster')}
                </th>
                {merged.columns.map(column => (
                  <th
                    key={column}
                    className="bg-bg-base cursor-pointer px-2 py-1 font-medium"
                    onClick={() => toggleSort(column)}
                  >
                    {column}
                    {mark(column)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, SHOWN_ROWS).map((row, i) => (
                <tr
                  key={`${row.clusterId}/${row.ref.uid ?? `${row.ref.namespace}/${row.ref.name}`}/${i}`}
                  className="border-border-subtle hover:bg-bg-hover cursor-pointer border-b"
                  onDoubleClick={() => openKubeObject(row.clusterId, row.ref)}
                >
                  <td className="text-accent px-2 py-1 whitespace-nowrap">{row.clusterName}</td>
                  {merged.columns.map(column => (
                    <td key={column} className="text-text-primary px-2 py-1 whitespace-nowrap">
                      {row.cells[column] === null || row.cells[column] === undefined
                        ? ''
                        : String(row.cells[column])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {merged && rows.length === 0 && (
          <div className="text-text-muted p-3 text-xs">
            {merged.rows.length === 0
              ? 'Nothing of this kind in these clusters.'
              : 'No row matches.'}
          </div>
        )}
        {merged && rows.length > SHOWN_ROWS && (
          <div className="text-text-muted p-3 text-xs">
            Showing the first {SHOWN_ROWS} rows. Filter to see others.
          </div>
        )}
      </div>
    </div>
  );
}
