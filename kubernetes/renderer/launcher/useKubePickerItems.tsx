import { useMemo } from 'react';
import type { LauncherPickerItem } from '@host/renderer/launcherKinds';
import { clusterMatchesText } from '../clusterMatch';
import { useKubeStore } from '../kube.store';
import { KubeClusterIcon } from '../kubeIcons';
import { connectKubeCluster } from '../openKubeCluster';
import { useScopedKubeClusters } from '../scopedClusters';
import { KubeClusterDetail } from './KubeClusterDetail';

/** The clusters the Schema app's picker offers. */
export function useKubePickerItems(): readonly LauncherPickerItem[] {
  const clusters = useScopedKubeClusters();
  const connections = useKubeStore(s => s.connections);
  return useMemo(
    () =>
      clusters.map(cluster => ({
        key: `cluster:${cluster.id}`,
        item: { kind: 'kubernetes' as const, id: cluster.id },
        section: 'Kubernetes clusters',
        title: cluster.name,
        subtitle: cluster.serverUrl,
        icon: <KubeClusterIcon size={13} />,
        matches: query => clusterMatchesText(cluster, query),
        // Connecting now lets a credential plugin ask for approval before the tree is read.
        connect: () => void connectKubeCluster(cluster.id),
        detail: (
          <KubeClusterDetail
            cluster={cluster}
            connected={connections[cluster.id]?.state === 'connected'}
          />
        )
      })),
    [clusters, connections]
  );
}
