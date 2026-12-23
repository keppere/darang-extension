import { kubeApi } from './kube.api';
import { hostDialogs } from '@host/renderer/dialogs';
import { useKubeStore } from './kube.store';
import { ensureKubeResourcesTab, openKubeOverviewTab as openOverview } from './kubeTabs';
import { pushRecentConnectionId } from '@host/renderer/recentConnections';
import type { KubeConnectResult } from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';

/**
 * Connect to a saved cluster, asking first — once per device — before running a credential plugin its kubeconfig
 * names, and saying plainly when it cannot be reached. Returns whether the cluster is connected. Nothing is opened
 * in the workspace: see {@link openKubeCluster} for that.
 */
export async function connectKubeCluster(id: string): Promise<boolean> {
  const kube = useKubeStore.getState();
  const cluster = kube.clusters.find(c => c.id === id);
  if (!cluster) return false;
  if (kube.connections[id]?.state === 'connected') return true;
  const dialog = hostDialogs;
  if (cluster.decryptionRequired) {
    await dialog.alert({
      title: 'Master key needed',
      message: `Unlock your master secret key to open ${cluster.name}.`
    });
    return false;
  }

  let result: KubeConnectResult;
  try {
    result = await kube.connect(id);
    if (result.pendingExec) {
      const plugin = result.pendingExec;
      const approved = await dialog.confirm({
        title: `Run ${plugin.command} to sign in to ${cluster.name}?`,
        message:
          `This cluster's kubeconfig asks Darang to run:\n\n${[plugin.command, ...plugin.args].join(' ')}\n\n` +
          'to get a login token. Darang runs it with a short environment and a time limit, and remembers your answer on this device only.',
        confirmText: 'Run it',
        cancelText: 'Cancel'
      });
      if (!approved) return false;
      await kubeApi.trustExec({ id, hash: plugin.hash });
      result = await kube.connect(id);
    }
  } catch (err) {
    await dialog.alert({
      title: `Could not open ${cluster.name}`,
      message: errorMessage(err)
    });
    return false;
  }

  if (!result.ok) {
    const failed = result.steps.find(s => s.state === 'error');
    await dialog.alert({
      title: `Could not open ${cluster.name}`,
      message: failed?.detail ?? 'The cluster could not be reached.'
    });
    return false;
  }
  return true;
}

/**
 * Open the cluster's Overview tab: one tab per cluster.
 */
export function openKubeOverviewTab(id: string): string {
  return openOverview(id, 'Overview');
}

/**
 * Open a saved cluster in the workspace: its section appears in the sidebar with its navigation tab and an
 * overview. Every surface that opens a cluster (the dialog's "Save and open", Home, the Explorer app, the
 * launcher's search) comes through here, so they behave the same. Returns whether the cluster is open.
 */
export async function openKubeCluster(id: string): Promise<boolean> {
  if (!(await connectKubeCluster(id))) return false;
  ensureKubeResourcesTab(id);
  openKubeOverviewTab(id);
  pushRecentConnectionId(id);
  return true;
}
