import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { LauncherRow } from '@host/renderer/launcherApps';
import { scopeOf, useKubeStore } from './kube.store';
import { buildKubeRows, type KubeNode, type KubeTreeState } from './kubeTree';
import { useKubeTreeStore } from './kubeTree.store';
import { useScopedKubeClusters } from './scopedClusters';
import { errorMessage } from '@shared/utils/errors';

const NO_STATE: KubeTreeState = { expanded: new Set(), contents: {} };

/** The prefix every row of a cluster's tree has inside the Explorer, so keys of two clusters never meet. */
export const kubeRowPrefix = (clusterId: string) => `kube:${clusterId}/`;

/** The cluster a prefixed row key belongs to. */
export function clusterOfKubeRowKey(key: string): string | null {
  if (!key.startsWith('kube:')) return null;
  const slash = key.indexOf('/');
  return slash > 5 ? key.slice(5, slash) : null;
}

export interface KubeTreeSetEntry {
  /** The tree's rows, indented under the cluster's own row; empty until it has loaded. */
  rows: LauncherRow[];
  status: 'loading' | 'ready';
  error: string;
}

export interface KubeTreeSet {
  byCluster: Record<string, KubeTreeSetEntry>;
  /** What each row stands for, by its prefixed key, across every cluster. */
  nodes: Map<string, KubeNode>;
  /** Open or close a row of any of the clusters. */
  toggle: (row: LauncherRow, open?: boolean) => void;
  /** Read a kind's objects again. */
  refresh: (node: Extract<KubeNode, { type: 'kind' }>, row?: LauncherRow) => void;
}

/**
 * Several clusters' trees at once, for the Explorer, which can have more than one cluster open. The same state as
 * one cluster's tree (`useKubeTreeRows`) for each, read in one place so the number of clusters can change without
 * the number of hooks changing.
 */
export function useKubeTreeSet(
  clusterIds: readonly string[],
  options: { depthOffset?: number } = {}
): KubeTreeSet {
  const { depthOffset = 1 } = options;
  const clusters = useScopedKubeClusters();
  const resources = useKubeStore(s => s.resources);
  const scopes = useKubeStore(s => s.scope);
  const loadResources = useKubeStore(s => s.loadResources);
  const trees = useKubeTreeStore(s => s.byCluster);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The ids as one string, so a new array with the same clusters in it changes nothing.
  const idsKey = clusterIds.join('\u0000');
  const ids = useMemo(() => (idsKey ? idsKey.split('\u0000') : []), [idsKey]);

  // `resources` changes as each loads; a cluster already loaded is skipped without the effect running again.
  const isLoaded = useEffectEvent((id: string) => !!resources[id]);

  // Each open cluster reads what it serves, once; a failure is that cluster's own.
  useEffect(() => {
    let current = true;
    for (const id of ids) {
      if (isLoaded(id)) continue;
      loadResources(id).catch(err => {
        if (current) setErrors(e => ({ ...e, [id]: errorMessage(err) }));
      });
    }
    return () => {
      current = false;
    };
  }, [ids, loadResources]);

  // A different namespace means what was listed is for another scope.
  useEffect(() => {
    for (const id of ids) {
      const list = resources[id];
      if (list) {
        useKubeTreeStore.getState().rescope(
          id,
          list,
          scopeOf(
            clusters.find(c => c.id === id),
            scopes
          )
        );
      }
    }
  }, [ids, resources, clusters, scopes]);

  const built = useMemo(() => {
    const byCluster: Record<string, KubeTreeSetEntry> = {};
    const nodes = new Map<string, KubeNode>();
    for (const id of ids) {
      const list = resources[id];
      // A failure is only the cluster's state until it has loaded.
      const error = list ? '' : (errors[id] ?? '');
      if (!list) {
        byCluster[id] = { rows: [], status: error ? 'ready' : 'loading', error };
        continue;
      }
      const tree = trees[id];
      const state: KubeTreeState = tree
        ? { expanded: new Set(tree.expanded), contents: tree.contents }
        : NO_STATE;
      const scope = scopeOf(
        clusters.find(c => c.id === id),
        scopes
      );
      const { rows, nodes: own } = buildKubeRows(list, state, '', scope === undefined);
      const prefix = kubeRowPrefix(id);
      byCluster[id] = {
        rows: rows.map(r => ({
          ...r,
          key: `${prefix}${r.key}`,
          depth: (r.depth ?? 0) + depthOffset
        })),
        status: 'ready',
        error
      };
      for (const [key, node] of own) nodes.set(`${prefix}${key}`, node);
    }
    return { byCluster, nodes };
  }, [ids, resources, trees, errors, clusters, scopes, depthOffset]);

  const toggle = useCallback<KubeTreeSet['toggle']>(
    (row, open) => {
      const id = clusterOfKubeRowKey(row.key);
      if (!id) return;
      const rowKey = row.key.slice(kubeRowPrefix(id).length);
      const node = built.nodes.get(row.key);
      const scope = scopeOf(
        clusters.find(c => c.id === id),
        scopes
      );
      const store = useKubeTreeStore.getState();
      const kind = node?.type === 'kind' ? node.info : undefined;
      if (open === !!row.expanded) return;
      if (open === undefined) store.toggle(id, rowKey, kind, scope);
      else if (open) store.expand(id, rowKey, kind, scope);
      else store.collapse(id, rowKey);
    },
    [built.nodes, clusters, scopes]
  );

  const refresh = useCallback<KubeTreeSet['refresh']>(
    (node, row) => {
      const id = row ? clusterOfKubeRowKey(row.key) : null;
      if (!id) return;
      void useKubeTreeStore.getState().load(
        id,
        node.info,
        scopeOf(
          clusters.find(c => c.id === id),
          scopes
        )
      );
    },
    [clusters, scopes]
  );

  return useMemo(() => ({ ...built, toggle, refresh }), [built, toggle, refresh]);
}
