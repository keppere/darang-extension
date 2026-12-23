import type { MenuItem } from '@host/renderer/ui';
import {
  ResourceCard,
  workspaceMenuItems,
  type CardStatus,
  type UsedAt
} from '@host/renderer/homeResources';
import { hostDialogs } from '@host/renderer/dialogs';
import { errorMessage } from '@shared/utils/errors';
import { isClusterReachable, useKubeStore } from '../kube.store';
import { KubeClusterIcon } from '../kubeIcons';
import { kubeClusterMenu } from '../clusterMenu';
import { openKubeCluster } from '../openKubeCluster';

/** A saved cluster on Home: its live state, a click opens it, and the ⋯ menu. Nothing once it is deleted. */
export function KubeClusterCard({ id, lastOpenedAt, now }: { id: string } & UsedAt) {
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === id));
  // Connected but not answering is not "connected": the status bar and the cluster section say so too.
  const status: CardStatus = useKubeStore(s => {
    const connection = s.connections[id];
    if (connection?.state === 'connected' && !isClusterReachable(connection)) return 'error';
    return connection?.state ?? 'disconnected';
  });
  if (!cluster) return null;

  const getMenuItems = (): MenuItem[] => {
    const base = kubeClusterMenu(cluster.id);
    // A locked cluster can't be saved again without its sealed credentials.
    if (cluster.decryptionRequired) return base;
    const move = workspaceMenuItems(cluster.projects, async projects => {
      try {
        await useKubeStore.getState().update({ id: cluster.id, name: cluster.name, projects });
      } catch (err) {
        await hostDialogs.alert({
          title: 'Could not update the cluster',
          message: errorMessage(err)
        });
      }
    });
    // The shared menu is Open, Terminal, ─, Edit, ─, Delete: the workspace entries go after Edit.
    const [openItem, ...rest] = base;
    return [openItem, ...rest.slice(0, 3), ...move, ...rest.slice(3)];
  };

  return (
    <ResourceCard
      icon={<KubeClusterIcon size={18} />}
      name={cluster.name}
      subtitle={cluster.serverUrl || cluster.contextName}
      kind="kubernetes"
      kindLabel="Kubernetes cluster"
      environment={cluster.environment}
      color={cluster.color}
      status={status}
      lastOpenedAt={lastOpenedAt}
      now={now}
      onOpen={() => openKubeCluster(cluster.id)}
      getMenuItems={getMenuItems}
    />
  );
}
