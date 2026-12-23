import { useMemo } from 'react';
import { keepOpen, type LauncherRow } from '@host/renderer/launcherApps';
import type { LauncherAppSection } from '@host/renderer/launcherKinds';
import { KubeClusterIcon } from '../kubeIcons';
import { connectKubeCluster, openKubeCluster } from '../openKubeCluster';
import { useScopedKubeClusters } from '../scopedClusters';
import { kubeHitRow, kubeRowHitKey, useKubeRowHandlers } from '../useKubeRowHandlers';
import { useKubeSearch } from '../useKubeSearch';
import { clusterOfKubeRowKey, useKubeTreeSet } from '../useKubeTreeSet';
import { useKubeExplorerStore } from './kubeExplorer.store';
import { KubeClusterDetail } from './KubeClusterDetail';

const KUBE_SECTION = 'Kubernetes';
const clusterRowKey = (id: string) => `kube-cluster:${id}`;
const clusterIdOfRow = (key: string) =>
  key.startsWith('kube-cluster:') ? key.slice('kube-cluster:'.length) : null;

/**
 * The Explorer's clusters: each one a folder that opens onto its kinds and objects (read live), and, searching, the clusters
 * that match and the objects the local index finds in any of them.
 */
export function useKubeExplorerSection(query: string): LauncherAppSection {
  const clusters = useScopedKubeClusters();
  const openClusters = useKubeExplorerStore(s => s.open);
  const toggleCluster = useKubeExplorerStore(s => s.toggle);
  const searching = !!query.trim();
  // The open clusters that still exist; none while searching, when the clusters that match are listed instead.
  const openIds = useMemo(
    () => (searching ? [] : openClusters.filter(id => clusters.some(c => c.id === id))),
    [searching, openClusters, clusters]
  );
  const kubeTree = useKubeTreeSet(openIds, { depthOffset: 1 });
  const hits = useKubeSearch(query, 20);
  const hitsByKey = useMemo(() => new Map(hits.map(h => [kubeRowHitKey(h), h] as const)), [hits]);

  const kubeRows = useMemo<LauncherRow[]>(() => {
    const q = query.trim().toLowerCase();
    const shown = searching
      ? clusters.filter(c =>
          [c.name, c.contextName, c.serverUrl].some(t => t.toLowerCase().includes(q))
        )
      : clusters;
    const out: LauncherRow[] = [];
    for (const c of shown) {
      out.push({
        key: clusterRowKey(c.id),
        title: c.name,
        // Right-aligned on the same line, as a database's host is.
        accessories: c.serverUrl,
        icon: <KubeClusterIcon size={13} />,
        depth: 0,
        section: KUBE_SECTION,
        ...(searching ? { match: q } : { expandable: true, expanded: openIds.includes(c.id) })
      });
      const entry = openIds.includes(c.id) ? kubeTree.byCluster[c.id] : undefined;
      if (entry) {
        // What the cluster's own tab would say while it has nothing to show yet.
        if (entry.error) {
          out.push({
            key: `kube-error:${c.id}`,
            title: entry.error,
            subtitle: 'Could not read this cluster',
            depth: 1,
            section: KUBE_SECTION
          });
        } else if (entry.status === 'loading') {
          out.push({
            key: `kube-loading:${c.id}`,
            title: 'Reading what this cluster serves…',
            depth: 1,
            section: KUBE_SECTION
          });
        } else {
          out.push(...entry.rows.map(r => ({ ...r, section: KUBE_SECTION })));
        }
      }
    }
    if (searching) out.push(...hits.map(hit => kubeHitRow(hit, query, KUBE_SECTION)));
    return out;
  }, [clusters, searching, query, openIds, kubeTree.byCluster, hits]);

  const kubeHandlers = useKubeRowHandlers(
    row => clusterOfKubeRowKey(row.key),
    kubeTree,
    kubeRows,
    hitsByKey
  );

  return useMemo<LauncherAppSection>(() => {
    const clusterOf = (row: LauncherRow) => {
      const id = clusterIdOfRow(row.key);
      return id ? clusters.find(c => c.id === id) : undefined;
    };
    const isStatus = (row: LauncherRow) =>
      row.key.startsWith('kube-error:') || row.key.startsWith('kube-loading:');
    const owns = (row: LauncherRow) =>
      !!clusterOf(row) || isStatus(row) || hitsByKey.has(row.key) || kubeTree.nodes.has(row.key);
    const openOrClose = (id: string, open?: boolean) => {
      const isOpen = openIds.includes(id);
      if (open === isOpen) return;
      toggleCluster(id);
      if (!isOpen) void connectKubeCluster(id);
    };
    return {
      rows: kubeRows,
      owns,
      primaryLabel: row => {
        if (clusterOf(row)) {
          if (searching) return 'Open Overview';
          return row.expanded ? 'Collapse' : 'Expand';
        }
        return kubeHandlers.primaryLabel(row);
      },
      activate: (row, opts) => {
        const cluster = clusterOf(row);
        if (cluster) {
          if (searching) {
            void openKubeCluster(cluster.id);
            return opts.keepOpen ? 'stay' : 'close';
          }
          openOrClose(cluster.id);
          return 'stay';
        }
        if (isStatus(row)) return 'stay';
        return kubeHandlers.activate(row, opts);
      },
      actions: row => {
        const cluster = clusterOf(row);
        if (cluster) {
          return [
            { label: 'Open overview', onClick: () => void openKubeCluster(cluster.id) },
            ...(searching
              ? []
              : [
                  {
                    label: row.expanded ? 'Collapse' : 'Expand',
                    onClick: keepOpen(() => openOrClose(cluster.id))
                  }
                ])
          ];
        }
        return kubeHandlers.actions(row);
      },
      onArrow: (row, dir) => {
        const cluster = clusterOf(row);
        if (cluster) {
          if (searching) return false;
          if (dir === 'right' && openIds.includes(cluster.id)) {
            // Already open: into its first row, as for any folder.
            const at = kubeRows.findIndex(r => r.key === row.key);
            const next = kubeRows[at + 1];
            return next && (next.depth ?? 0) > (row.depth ?? 0) ? { highlight: next.key } : true;
          }
          openOrClose(cluster.id, dir === 'right');
          return true;
        }
        return kubeHandlers.onArrow?.(row, dir) ?? false;
      },
      renderDetail: row => {
        const cluster = clusterOf(row);
        if (cluster) return <KubeClusterDetail cluster={cluster} />;
        return kubeHandlers.renderDetail?.(row) ?? null;
      }
    };
  }, [
    clusters,
    kubeRows,
    kubeTree.nodes,
    hitsByKey,
    kubeHandlers,
    openIds,
    toggleCluster,
    searching
  ]);
}
