import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  savedColumnWidths,
  setHiddenColumns,
  suggestColumnWidths,
  useHiddenColumns
} from '@host/renderer/gridColumns';
import { Search } from 'lucide-react';
import { AbcGrid } from '@host/renderer/grid';
import { Button, ContextMenu, Input, Select, type MenuItem } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { scopeOf, useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import type { KubeResourceInfo } from '@ext/kubernetes/shared/types';
import { displayOrder, suggestedWidths, toGrid, gridRowKey, type SortConfig } from '../listRows';
import { useKubeList } from '../useKubeList';
import { useReReadOnRecovery } from '../useReReadOnRecovery';
import { useKubeTabStatusStore } from '../kubeTabStatus.store';
import { kubeObjectMenu } from '../objectMenu';
import { openKubeLink, openKubeObject } from '../openKubeObject';
import { kubeStatusTone } from '../statusTone';
import { kubeKindTitle } from '../kubeTree';
import { useKubeMetrics } from '../useKubeMetrics';
import { withMetrics } from '../metrics';
import { columnsFor } from '../columns';
import { useKubeZone } from '../kubeTime';
import { errorMessage } from '@shared/utils/errors';

const ALL_NAMESPACES = '\u0000all';
/** A filter reads on through the pages for matches, up to this many rows. */
const FILTER_LOAD_CAP = 5000;

const NOOP = () => undefined;
const NO_PENDING: never[] = [];

/**
 * One kind of resource on the results grid — sort, filter, copy, choose columns — kept current by a watch.
 * Columns are the ones the cluster prints for `kubectl get`, so every kind and every custom resource has the
 * right ones with nothing written for it.
 */
export function KubeListTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const key = tab.kubeResource;
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const resources = useKubeStore(s => s.resources[clusterId]);
  const scopes = useKubeStore(s => s.scope);
  const loadResources = useKubeStore(s => s.loadResources);
  const setScope = useKubeStore(s => s.setScope);

  const info: KubeResourceInfo | undefined = resources?.find(
    r => r.group === key?.group && r.resource === key?.resource
  );
  // A cluster-wide kind has no namespace to be in.
  const scope = (info?.namespaced ? scopeOf(cluster, scopes) : undefined) || undefined;
  const specs = info ? columnsFor(info.group, info.resource) : undefined;

  const keyInfo = useMemo(
    () =>
      info ? { group: info.group, version: info.version, resource: info.resource } : undefined,
    [info]
  );
  const [resourceError, setResourceError] = useState('');
  const {
    list,
    loading,
    loadingMore,
    error: listError,
    live,
    retrying,
    loadMore,
    refresh
  } = useKubeList({
    clusterId,
    key: keyInfo,
    namespace: scope,
    withObjects: !!specs,
    enabled: !!(clusterId && info)
  });
  const error = listError || resourceError;

  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<SortConfig>(null);
  // Events open newest first (the API lists them oldest first, which buries the one that just happened) until the person sorts.
  const sortTouched = useRef(false);
  const filterInput = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (clusterId && !resources)
      loadResources(clusterId).catch(err => setResourceError(errorMessage(err)));
  }, [clusterId, resources, loadResources]);
  useEffect(() => {
    if (clusterId && resources) {
      void kubeApi
        .namespaces(clusterId)
        .then(setNamespaces)
        .catch(() => setNamespaces([]));
    }
  }, [clusterId, resources]);

  // Pods and nodes get CPU and memory columns when the cluster has metrics-server.
  const metricsKind =
    key?.group === '' && (key.resource === 'pods' || key.resource === 'nodes')
      ? key.resource
      : null;
  const metrics = useKubeMetrics(
    clusterId,
    metricsKind,
    metricsKind === 'pods' ? scope : undefined
  );
  const shown = useMemo(
    () =>
      list && (!specs || !list.objects) && metricsKind && metrics.available
        ? withMetrics(list, metricsKind, metrics.rows)
        : list,
    [list, specs, metricsKind, metrics.available, metrics.rows]
  );
  const zone = useKubeZone();
  const columnCtx = useMemo(
    () => ({ now, metrics: metrics.rows, zone }),
    [now, metrics.rows, zone]
  );
  const grid = useMemo(
    () =>
      shown ? toGrid(shown, scope === undefined && !!info?.namespaced, specs, columnCtx) : null,
    [shown, scope, info, specs, columnCtx]
  );
  // A column starts as wide as what it holds (once per kind and cluster; the person's own widths win).
  const gridKey = `kube:${clusterId}:${key?.group}/${key?.resource}`;
  const initialWidths = useMemo(
    () => (grid && grid.rows.length > 0 ? suggestedWidths(grid) : undefined),
    [grid]
  );
  const sized = useRef(new Set<string>());
  useEffect(() => {
    if (!grid || grid.rows.length === 0 || sized.current.has(gridKey)) return;
    sized.current.add(gridKey);
    const existing = savedColumnWidths(gridKey);
    if (Object.keys(existing ?? {}).length > 0) return;
    // In memory only: these are a starting point, not the person's choice (a drag saves them with the rest).
    suggestColumnWidths(gridKey, suggestedWidths(grid, existing));
  }, [grid, gridKey]);
  // Every column is shown at the start; the column menu still lets the person hide one, and the choice is kept for this kind and cluster
  // (closing the tab or restarting the app does not bring it back), like the widths.
  const persistedHidden = useHiddenColumns(gridKey);
  const hiddenColumns = useMemo(() => new Set(persistedHidden ?? []), [persistedHidden]);
  const isEvents = key?.resource === 'events';
  const hasLastSeen = !!grid?.fields.some(f => f.name === 'Last Seen');
  useEffect(() => {
    if (isEvents && hasLastSeen && !sortTouched.current) {
      setSort(current => current ?? { column: 'Last Seen', direction: 'DESC' });
    }
  }, [isEvents, hasLastSeen]);
  const order = useMemo(() => (grid ? displayOrder(grid, filter, sort) : []), [grid, filter, sort]);
  const shownRows = useMemo(
    () => (grid ? order.map(index => grid.rows[index]) : []),
    [grid, order]
  );
  /** What a click on a link cell opens: the grid's display row maps back to the list's row through `order`. */
  const linkTarget = useCallback(
    (displayIndex: number, column: string) => grid?.links[order[displayIndex]]?.[column],
    [grid, order]
  );
  const onLinkClick = useCallback(
    (displayIndex: number, column: string) => {
      const target = linkTarget(displayIndex, column);
      if (target) openKubeLink(clusterId, target);
    },
    [linkTarget, clusterId]
  );
  const linkable = useCallback(
    (displayIndex: number, column: string) => !!linkTarget(displayIndex, column),
    [linkTarget]
  );
  const visibleFields = useMemo(
    () => (grid ? grid.fields.filter(f => !hiddenColumns.has(f.name)) : []),
    [grid, hiddenColumns]
  );

  // A filter that only looked at the first page would say "nothing" about rows that are one page away: read on.
  useEffect(() => {
    if (
      filter.trim() &&
      list?.continue &&
      list.rows.length < FILTER_LOAD_CAP &&
      !loadingMore &&
      !error
    ) {
      void loadMore();
    }
  }, [filter, list?.continue, list?.rows.length, loadingMore, loadMore, error]);

  const refOf = (displayIndex: number) => (list ? list.refs[order[displayIndex]] : undefined);

  const onContext = (rowIndex: number, _col: string | null, _sel: number[], event: MouseEvent) => {
    const ref = refOf(rowIndex);
    if (!ref) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, items: kubeObjectMenu(clusterId, ref) });
  };

  const namespaceOptions = useMemo(() => {
    const names = new Set(namespaces);
    if (scope) names.add(scope);
    return [
      { value: ALL_NAMESPACES, label: 'All namespaces' },
      ...[...names].sort().map(name => ({ value: name, label: name }))
    ];
  }, [namespaces, scope]);

  const onRefresh = useCallback(() => {
    setResourceError('');
    refresh();
  }, [refresh]);

  useReReadOnRecovery(clusterId, onRefresh);

  const title = info ? kubeKindTitle(info) : (key?.resource ?? 'Resources');

  // The status bar says how many rows there are and whether the list follows the cluster.
  const loadedCount = list?.rows.length ?? 0;
  const shownCount = shownRows.length;
  const more = !!list?.continue;
  const isFiltered = !!filter.trim();
  useEffect(() => {
    useKubeTabStatusStore.getState().publish(tab.id, {
      type: 'list',
      shown: shownCount,
      loaded: loadedCount,
      more,
      loading: loading || loadingMore,
      live,
      retrying,
      filtered: isFiltered
    });
  }, [tab.id, shownCount, loadedCount, more, loading, loadingMore, live, retrying, isFiltered]);
  useEffect(() => () => useKubeTabStatusStore.getState().clear(tab.id), [tab.id]);

  return (
    <div
      className="bg-bg-base flex h-full w-full min-w-0 flex-col"
      onKeyDown={event => {
        // Find, in a list, is its filter: the keystroke bubbles up from whatever has focus inside this tab (the grid), never from another tab.
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === 'f'
        ) {
          event.preventDefault();
          filterInput.current?.focus();
          filterInput.current?.select();
        }
      }}
    >
      <div className="border-border flex h-(--header-height) shrink-0 items-center gap-2 border-b px-2">
        {info?.namespaced && (
          <div className="w-44 shrink-0">
            <Select
              size="sm"
              aria-label="Namespace"
              value={scope ?? ALL_NAMESPACES}
              onChange={e =>
                setScope(clusterId, e.target.value === ALL_NAMESPACES ? undefined : e.target.value)
              }
              options={namespaceOptions}
            />
          </div>
        )}
        <div className="w-60 min-w-0">
          <Input
            ref={filterInput}
            size="sm"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder={`Filter ${title.toLowerCase()}…`}
            aria-label={`Filter ${title}`}
            leftIcon={<Search size={12} />}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {cluster?.readOnly && (
            <span className="border-border text-text-muted rounded border px-1.5 text-[10px] leading-4">
              Read-only
            </span>
          )}
          <Button size="sm" onClick={onRefresh} loading={loading}>
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {error}
          {retrying && ' · Trying again…'}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {grid && (
          <AbcGrid
            fields={visibleFields}
            allFields={grid.fields}
            hiddenColumns={hiddenColumns}
            onToggleColumn={name => {
              const next = new Set(hiddenColumns);
              if (next.has(name)) next.delete(name);
              else next.add(name);
              setHiddenColumns(gridKey, [...next]);
            }}
            onShowAllColumns={() => setHiddenColumns(gridKey, [])}
            onHideAllColumns={() =>
              setHiddenColumns(
                gridKey,
                grid.fields.slice(1).map(f => f.name)
              )
            }
            rows={shownRows}
            pendingEdits={NO_PENDING}
            pendingDeletes={NO_PENDING}
            pendingInserts={NO_PENDING}
            editabilityContext={null}
            onCellValueChanged={NOOP}
            onPendingInsertCellChange={NOOP}
            onCellContextMenu={onContext}
            tableKey={gridKey}
            initialColumnWidths={initialWidths}
            hasMore={!!list?.continue}
            isLoadingMore={loadingMore}
            onLoadMore={() => void loadMore()}
            sortConfig={sort ? { ...sort, type: 'local' } : null}
            onHeaderMenuClick={name => {
              sortTouched.current = true;
              setSort(s =>
                s?.column !== name
                  ? { column: name, direction: 'ASC' }
                  : s.direction === 'ASC'
                    ? { column: name, direction: 'DESC' }
                    : null
              );
            }}
            onRowClick={NOOP}
            rowKey={gridRowKey}
            onLinkClick={onLinkClick}
            linkable={linkable}
            statusTone={kubeStatusTone}
            onRowHeaderDoubleClick={index => {
              const ref = refOf(index);
              if (ref) openKubeObject(clusterId, ref);
            }}
            onRefresh={onRefresh}
          />
        )}
        {!grid && !error && (
          <div className="text-text-muted p-6 text-center text-xs">
            {loading ? 'Loading…' : 'Waiting for the cluster…'}
          </div>
        )}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
