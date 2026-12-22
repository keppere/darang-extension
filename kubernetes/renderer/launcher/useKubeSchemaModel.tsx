import { useMemo } from 'react';
import {
  keepOpen,
  ScopeChip,
  type LauncherAppModel,
  type LauncherRow
} from '@host/renderer/launcherApps';
import type { MenuItem } from '@host/renderer/ui';
import { useKubeStore } from '../kube.store';
import {
  hitsNotInTree,
  kubeRowHitKey,
  kubeHitRow,
  KUBE_HITS_SECTION,
  useKubeRowHandlers
} from '../useKubeRowHandlers';
import { useKubeSearch } from '../useKubeSearch';
import { useKubeTreeRows } from '../useKubeTreeRows';

/**
 * The Schema app on a Kubernetes cluster: its tree of kinds and objects — the same rows as the cluster's
 * Resources tab, from the same state — and, while searching, the matches from the whole cluster's local index
 * below it, so an object is found without opening its kind first.
 *
 * `clusterId` null means a database (or the picker) is showing instead: every hook still runs, nothing loads.
 */
export function useKubeSchemaModel(
  query: string,
  clusterId: string | null,
  openPicker: () => void
): LauncherAppModel {
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const state = useKubeStore(s => (clusterId ? s.connections[clusterId]?.state : undefined));
  const active = !!clusterId && !!cluster;

  const tree = useKubeTreeRows(clusterId, query, { active });
  const allHits = useKubeSearch(active ? query : '', 40);

  const hits = useMemo(
    () =>
      hitsNotInTree(
        allHits.filter(h => h.clusterId === clusterId),
        tree
      ),
    [allHits, clusterId, tree]
  );
  const hitsByKey = useMemo(() => new Map(hits.map(h => [kubeRowHitKey(h), h] as const)), [hits]);

  const rows = useMemo<LauncherRow[]>(
    () =>
      active ? [...tree.rows, ...hits.map(hit => kubeHitRow(hit, query, KUBE_HITS_SECTION))] : [],
    [active, tree.rows, hits, query]
  );

  const extraActions = useMemo<MenuItem[]>(
    () => [{ label: 'Browse another connection…', onClick: keepOpen(() => openPicker()) }],
    [openPicker]
  );
  const handlers = useKubeRowHandlers(clusterId, tree, rows, hitsByKey, extraActions);

  return useMemo<LauncherAppModel>(() => {
    const name = cluster?.name ?? 'cluster';
    return {
      ...handlers,
      rows,
      status: tree.status,
      emptyMessage: tree.error
        ? tree.error
        : query.trim()
          ? `Nothing in ${name} matches “${query.trim()}”. Open a kind to search its objects.`
          : 'This cluster serves nothing this account may list.',
      placeholder: `Search ${name}…`,
      context: `Schema · ${name}`,
      viewKey: `kube:${clusterId ?? ''}`,
      fieldChips: cluster ? (
        <ScopeChip
          label={`${cluster.name} · ${tree.scope ?? 'all namespaces'}`}
          connected={state === 'connected'}
          onClick={openPicker}
        />
      ) : undefined
    };
  }, [
    handlers,
    rows,
    tree.status,
    tree.error,
    tree.scope,
    cluster,
    clusterId,
    state,
    query,
    openPicker
  ]);
}
