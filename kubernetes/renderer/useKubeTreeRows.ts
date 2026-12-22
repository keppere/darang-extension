import { useCallback, useEffect, useMemo, useState } from 'react';
import type { LauncherRow } from '@host/renderer/launcherApps';
import { scopeOf, useKubeStore } from './kube.store';
import { buildKubeRows, type KubeNode, type KubeTreeState } from './kubeTree';
import { useKubeTreeStore } from './kubeTree.store';
import { errorMessage } from '@shared/utils/errors';

const NO_STATE: KubeTreeState = { expanded: new Set(), contents: {} };

export interface KubeTreeRows {
  rows: LauncherRow[];
  /** What each row stands for, by the row's key. */
  nodes: Map<string, KubeNode>;
  status: 'loading' | 'ready';
  error: string;
  scope: string | undefined;
  /** Open or close a row (or force it one way). A kind opening loads its objects. */
  toggle: (row: LauncherRow, open?: boolean) => void;
  refresh: (node: Extract<KubeNode, { type: 'kind' }>, row?: LauncherRow) => void;
}

/**
 * One cluster's tree as launcher rows, for the apps that draw trees (Schema, Explorer): the same groups, kinds and
 * objects as the Resources tab, from the same state, so a kind opened in one is open in the other.
 *
 * `active` false keeps every hook running (their order must not change) and loads nothing.
 */
export function useKubeTreeRows(
  clusterId: string | null,
  query: string,
  options: { active?: boolean; keyPrefix?: string; depthOffset?: number } = {}
): KubeTreeRows {
  const { active = true, keyPrefix = '', depthOffset = 0 } = options;
  const id = clusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === id));
  const resources = useKubeStore(s => s.resources[id]);
  const scopes = useKubeStore(s => s.scope);
  const loadResources = useKubeStore(s => s.loadResources);
  const tree = useKubeTreeStore(s => s.byCluster[id]);
  const scope = scopeOf(cluster, scopes);
  const [failure, setFailure] = useState({ clusterId: '', message: '' });
  // A failure is that cluster's own: another cluster starts without one.
  const error = failure.clusterId === id ? failure.message : '';

  useEffect(() => {
    if (!active || !id || resources) return;
    // Only this cluster's own failure may land: another cluster, or an unmount, has moved on.
    let current = true;
    loadResources(id).catch(err => {
      if (current) setFailure({ clusterId: id, message: errorMessage(err) });
    });
    return () => {
      current = false;
    };
  }, [active, id, resources, loadResources]);

  // A different namespace means what was listed is for another scope.
  useEffect(() => {
    if (active && id && resources) useKubeTreeStore.getState().rescope(id, resources, scope);
  }, [active, id, resources, scope]);

  const state = useMemo<KubeTreeState>(
    () =>
      tree
        ? {
            expanded: new Set(tree.expanded),
            contents: tree.contents,
            applications: tree.applications
          }
        : NO_STATE,
    [tree]
  );
  const built = useMemo(() => {
    if (!active || !resources)
      return { rows: [] as LauncherRow[], nodes: new Map<string, KubeNode>() };
    const { rows, nodes } = buildKubeRows(resources, state, query.trim(), scope === undefined);
    if (!keyPrefix && depthOffset === 0) return { rows, nodes };
    // Rows meant to sit inside another tree (the Explorer's): their keys must not collide with another
    // cluster's, and they are indented under it.
    return {
      rows: rows.map(r => ({
        ...r,
        key: `${keyPrefix}${r.key}`,
        depth: (r.depth ?? 0) + depthOffset
      })),
      nodes: new Map([...nodes].map(([key, node]) => [`${keyPrefix}${key}`, node] as const))
    };
  }, [active, resources, state, query, scope, keyPrefix, depthOffset]);

  const toggle = useCallback<KubeTreeRows['toggle']>(
    (row, open) => {
      const rowKey = keyPrefix ? row.key.slice(keyPrefix.length) : row.key;
      const node = built.nodes.get(row.key);
      const store = useKubeTreeStore.getState();
      const kind = node?.type === 'kind' ? node.info : undefined;
      const isOpen = !!row.expanded;
      if (open === isOpen) return;
      if (open === undefined) store.toggle(id, rowKey, kind, scope);
      else if (open) store.expand(id, rowKey, kind, scope);
      else store.collapse(id, rowKey);
    },
    [built.nodes, id, keyPrefix, scope]
  );
  const refresh = useCallback<KubeTreeRows['refresh']>(
    node => void useKubeTreeStore.getState().load(id, node.info, scope),
    [id, scope]
  );

  // One object while nothing it is made of has changed, so the models built on it stay still.
  const status = active && id && !resources && !error ? 'loading' : 'ready';
  return useMemo(
    () => ({ ...built, status, error, scope, toggle, refresh }),
    [built, status, error, scope, toggle, refresh]
  );
}
