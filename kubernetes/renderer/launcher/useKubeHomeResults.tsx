import { useMemo } from 'react';
import type { KubeClusterConfig, KubeIndexHit } from '@ext/kubernetes/shared/types';
import { timeAgo } from '@host/renderer/time';
import type { MenuItem } from '@host/renderer/ui';
import type { LauncherKindResult } from '@host/renderer/launcherKinds';
import { clusterMatchesText } from '../clusterMatch';
import { kubeClusterMenu } from '../clusterMenu';
import { KubeClusterIcon, KubeKindIcon } from '../kubeIcons';
import { kubeObjectMenu } from '../objectMenu';
import { openKubeCluster } from '../openKubeCluster';
import { openKubeHit, refOfHit } from '../openKubeHit';
import { useScopedKubeClusters } from '../scopedClusters';
import { useKubeSearch } from '../useKubeSearch';

const SECTION = 'Kubernetes';

const clusterResult = (cluster: KubeClusterConfig): LauncherKindResult => ({
  key: `kubeCluster:${cluster.id}`,
  section: SECTION,
  icon: <KubeClusterIcon size={13} />,
  title: cluster.name,
  badge: 'cluster',
  detail: cluster.serverUrl || cluster.contextName,
  open: () => void openKubeCluster(cluster.id),
  menu: () => kubeClusterMenu(cluster.id)
});

/** The same actions the cluster's own tree offers, opened through the cluster so it connects first. */
function hitMenu(hit: KubeIndexHit): MenuItem[] {
  return kubeObjectMenu(hit.clusterId, refOfHit(hit)).map(item => {
    if (item.label === 'Open') return { ...item, onClick: () => void openKubeHit(hit) };
    if (item.label === 'View YAML')
      return { ...item, onClick: () => void openKubeHit(hit, 'yaml') };
    if (item.label === 'Events') return { ...item, onClick: () => void openKubeHit(hit, 'events') };
    return item;
  });
}

const hitKey = (hit: KubeIndexHit): string =>
  [hit.clusterId, hit.group || 'core', hit.resource, hit.namespace ?? '', hit.name].join('/');

const hitResult = (hit: KubeIndexHit): LauncherKindResult => ({
  key: `kube:${hitKey(hit)}`,
  section: SECTION,
  icon: <KubeKindIcon kind={hit.kind} group={hit.group} size={13} />,
  title: hit.name,
  badge: hit.kind,
  detail: [hit.clusterName, hit.namespace].filter(Boolean).join(' / '),
  // A cluster is only ever searched from the local index, so it says so, as an indexed table does.
  note: `indexed ${timeAgo(hit.indexedAt)}`,
  open: () => void openKubeHit(hit),
  menu: () => hitMenu(hit)
});

/**
 * The saved clusters by name, address or context, then their objects from the local index (found whether or not the
 * cluster is connected): the index finds what is inside a cluster, never the cluster.
 */
export function useKubeHomeResults(query: string): LauncherKindResult[] {
  const hits = useKubeSearch(query);
  const clusters = useScopedKubeClusters();
  return useMemo(
    () => [
      ...(query.trim()
        ? clusters.filter(c => clusterMatchesText(c, query)).map(clusterResult)
        : []),
      ...hits.map(hitResult)
    ],
    [clusters, hits, query]
  );
}
