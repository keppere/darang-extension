import { lazy, Suspense, useCallback, useMemo } from 'react';
import { ErrorBoundary } from '@host/renderer/ui';
import { timeAgo } from '@host/renderer/time';
import { keepOpen } from '@host/renderer/launcherApps';
import type { LauncherAppModel, LauncherRow } from '@host/renderer/launcherApps';
import type { MenuItem } from '@host/renderer/ui';
import type { KubeIndexHit } from '@ext/kubernetes/shared/types';
import { KubeKindIcon } from './kubeIcons';
import { kubeKindMenu, kubeObjectMenu } from './objectMenu';
import { openKubeKind, openKubeObject } from './openKubeObject';
import { openKubeHit } from './openKubeHit';
import { openKubePage } from './openKubePage';
import { openKubeApplication } from './openKubeTool';
import type { KubeTreeRows } from './useKubeTreeRows';

/** The detail pane is read when a row is first selected, not with the app. */
const KubeDetailPane = lazy(async () => ({
  default: (await import('./components/KubeDetailPane')).KubeDetailPane
}));

export const KUBE_HITS_SECTION = 'Everywhere in this cluster';

/** The row of a search hit, and the key it is found by. */
export const kubeRowHitKey = (hit: KubeIndexHit) =>
  `hit:${hit.clusterId}/${hit.group}/${hit.resource}/${hit.namespace ?? ''}/${hit.name}`;

export const kubeHitRow = (hit: KubeIndexHit, query: string, section: string): LauncherRow => ({
  key: kubeRowHitKey(hit),
  title: hit.name,
  subtitle: [hit.kind, hit.namespace].filter(Boolean).join(' · '),
  icon: <KubeKindIcon kind={hit.kind} group={hit.group} size={13} />,
  section,
  match: query.trim().split(/\s+/)[0]
});

/** Hits that the tree is already showing as an object row need not appear twice. */
export function hitsNotInTree(hits: readonly KubeIndexHit[], tree: KubeTreeRows): KubeIndexHit[] {
  const shown = new Set<string>();
  for (const node of tree.nodes.values()) {
    if (node.type === 'object') {
      shown.add(
        `${node.info.group}/${node.info.resource}/${node.ref.namespace ?? ''}/${node.ref.name}`
      );
    }
  }
  return hits.filter(h => !shown.has(`${h.group}/${h.resource}/${h.namespace ?? ''}/${h.name}`));
}

type Handlers = Pick<
  LauncherAppModel,
  'activate' | 'actions' | 'onArrow' | 'primaryLabel' | 'renderDetail'
>;

/**
 * What the launcher's apps do with the rows of a cluster's tree and its search hits: open, act on, arrow
 * through and describe them. One definition for the Schema app and the Explorer, so a Deployment behaves the
 * same in both (and in the Resources tab, whose menu it shares).
 *
 * `rows` is the whole list the arrows move through; `extraActions` ends every actions menu.
 */
export function useKubeRowHandlers(
  /** The cluster the rows are of: one id, or (when several trees are listed together) a function of the row. */
  clusterOf: string | null | ((row: LauncherRow) => string | null),
  tree: Pick<KubeTreeRows, 'nodes' | 'toggle' | 'refresh'>,
  rows: readonly LauncherRow[],
  hits: ReadonlyMap<string, KubeIndexHit>,
  extraActions: MenuItem[] = []
): Handlers {
  const idOf = useCallback(
    (row: LauncherRow): string | null =>
      typeof clusterOf === 'function' ? clusterOf(row) : clusterOf,
    [clusterOf]
  );
  const tail = useMemo<MenuItem[]>(
    () => (extraActions.length ? [{ divider: true }, ...extraActions] : []),
    [extraActions]
  );

  const actions = useCallback(
    (row: LauncherRow): MenuItem[] => {
      const hit = hits.get(row.key);
      if (hit) {
        return [
          { label: 'Open', onClick: () => void openKubeHit(hit) },
          { label: 'View YAML', onClick: () => void openKubeHit(hit, 'yaml') },
          { label: 'Events', onClick: () => void openKubeHit(hit, 'events') },
          ...tail
        ];
      }
      const clusterId = idOf(row);
      if (!clusterId) return [];
      const node = tree.nodes.get(row.key);
      if (node?.type === 'page') {
        const page = node.page;
        return [
          {
            label: 'Open',
            onClick: () => openKubePage(clusterId, page)
          },
          ...tail
        ];
      }
      if (node?.type === 'application') {
        return [
          { label: 'Open', onClick: () => openKubeApplication(clusterId, node.app) },
          ...tail
        ];
      }
      if (node?.type === 'object') return [...kubeObjectMenu(clusterId, node.ref), ...tail];
      if (node?.type === 'kind') {
        return [...kubeKindMenu(clusterId, node.info, () => tree.refresh(node, row)), ...tail];
      }
      return [
        { label: row.expanded ? 'Collapse' : 'Expand', onClick: keepOpen(() => tree.toggle(row)) },
        ...tail
      ];
    },
    [idOf, hits, tree, tail]
  );

  const activate = useCallback<Handlers['activate']>(
    (row, opts) => {
      const hit = hits.get(row.key);
      if (hit) {
        void openKubeHit(hit);
        return opts.keepOpen ? 'stay' : 'close';
      }
      const clusterId = idOf(row);
      const node = clusterId ? tree.nodes.get(row.key) : undefined;
      if (clusterId && node?.type === 'page') {
        openKubePage(clusterId, node.page);
      } else if (clusterId && node?.type === 'application') {
        openKubeApplication(clusterId, node.app);
      } else if (clusterId && node?.type === 'object') openKubeObject(clusterId, node.ref);
      else if (clusterId && node?.type === 'kind') openKubeKind(clusterId, node.info);
      else {
        tree.toggle(row);
        return 'stay';
      }
      return opts.keepOpen ? 'stay' : 'close';
    },
    [idOf, hits, tree]
  );

  const onArrow = useCallback<NonNullable<Handlers['onArrow']>>(
    (row, dir) => {
      const at = rows.findIndex(r => r.key === row.key);
      if (dir === 'right') {
        if (!row.expandable) return false;
        if (!row.expanded) {
          tree.toggle(row, true);
          return true;
        }
        const next = rows[at + 1];
        return next && (next.depth ?? 0) > (row.depth ?? 0) ? { highlight: next.key } : true;
      }
      if (row.expandable && row.expanded) {
        tree.toggle(row, false);
        return true;
      }
      // To the row's parent: the nearest row above that sits one level up.
      for (let i = at - 1; i >= 0; i--) {
        if ((rows[i].depth ?? 0) < (row.depth ?? 0)) return { highlight: rows[i].key };
      }
      return false;
    },
    [rows, tree]
  );

  const primaryLabel = useCallback<Handlers['primaryLabel']>(
    row => {
      if (hits.has(row.key)) return 'Open';
      const node = tree.nodes.get(row.key);
      return node?.type === 'page' || node?.type === 'application'
        ? 'Open'
        : node?.type === 'object'
          ? 'Open'
          : node?.type === 'kind'
            ? 'Open List'
            : row.expanded
              ? 'Collapse'
              : 'Expand';
    },
    [hits, tree]
  );

  const renderDetail = useCallback<NonNullable<Handlers['renderDetail']>>(
    row => {
      const hit = hits.get(row.key);
      if (hit) {
        return (
          <div className="flex flex-col gap-1">
            <div className="text-text-primary text-sm font-semibold">{hit.name}</div>
            <div className="text-text-muted text-xs">
              {hit.kind}
              {hit.namespace ? ` in ${hit.namespace}` : ''} · {hit.clusterName}
            </div>
            <div className="text-text-muted text-[10.5px]">
              From the search index, read {timeAgo(hit.indexedAt)}. Open it to see it live.
            </div>
          </div>
        );
      }
      const node = tree.nodes.get(row.key);
      const clusterId = idOf(row);
      return clusterId && node ? (
        <ErrorBoundary key={row.key}>
          <Suspense fallback={null}>
            <KubeDetailPane clusterId={clusterId} node={node} />
          </Suspense>
        </ErrorBoundary>
      ) : null;
    },
    [idOf, hits, tree]
  );

  return { activate, actions, onArrow, primaryLabel, renderDetail };
}
