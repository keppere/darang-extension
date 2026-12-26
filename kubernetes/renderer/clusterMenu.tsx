import type { MenuItem } from '@host/renderer/ui';
import { editSavedConnection } from '@host/renderer/uiState';
import { hostDialogs } from '@host/renderer/dialogs';
import { EditIcon, OpenIcon, TerminalIcon, TrashIcon } from '@host/renderer/icons';
import { connectionsTunnelledThrough } from '@host/renderer/query';
import { throughCluster } from './connection/throughCluster';
import { useKubeStore } from './kube.store';
import { closeKubeCluster } from './closeKubeCluster';
import { openKubeCluster } from './openKubeCluster';
import { openKubeTerminal } from './openKubeTool';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-menu');

/** Open the connection dialog on a saved cluster. */
function editKubeCluster(clusterId: string): void {
  editSavedConnection(clusterId);
}

/** Delete a saved cluster after confirming; its tabs close with it. */
async function deleteKubeCluster(clusterId: string): Promise<void> {
  const cluster = useKubeStore.getState().clusters.find(c => c.id === clusterId);
  if (!cluster) return;
  const dependents = connectionsTunnelledThrough(throughCluster(clusterId)).map(({ name }) => name);
  const ok = await hostDialogs.confirm({
    title: `Delete ${cluster.name}?`,
    message:
      'The saved cluster and its credentials are removed from this device and your other devices. ' +
      'Nothing in the cluster itself is touched.' +
      (dependents.length > 0
        ? ` ${dependents.join(', ')} connect${dependents.length === 1 ? 's' : ''} through it` +
          ' and will need another route.'
        : ''),
    confirmText: 'Delete',
    isDangerous: true
  });
  if (!ok) return;
  try {
    // A cluster that is down may not close cleanly; that must not keep it from being removed.
    await bestEffort(closeKubeCluster(clusterId), 'close cluster before delete', log);
    await useKubeStore.getState().remove(clusterId);
  } catch (err) {
    await hostDialogs.alert({ title: 'Could not delete the cluster', message: errorMessage(err) });
  }
}

/** The actions for a saved cluster wherever it is listed outside the workspace (Home). */
export function kubeClusterMenu(clusterId: string): MenuItem[] {
  return [
    { label: 'Open', icon: <OpenIcon />, onClick: () => void openKubeCluster(clusterId) },
    { label: 'Terminal', icon: <TerminalIcon />, onClick: () => void openKubeTerminal(clusterId) },
    { divider: true },
    { label: 'Edit cluster…', icon: <EditIcon />, onClick: () => editKubeCluster(clusterId) },
    { divider: true },
    {
      label: 'Delete cluster…',
      icon: <TrashIcon />,
      danger: true,
      onClick: () => void deleteKubeCluster(clusterId)
    }
  ];
}
