import { useKubeStore } from './kube.store';
import { closeTabs, dropTabs, listTabs } from '@host/renderer/tabs';
import { listKubeTabs } from './kubeTabs';
import { useKubeTreeStore } from './kubeTree.store';
import { useMetricsHistoryStore } from './metricsHistory.store';
import { forgetCachedObjects } from './objectViewCache';
import { forgetPrometheusMemory } from './useKubeMetricsData';

const isResourcesTab = (tabId: string): boolean =>
  listTabs('kube-resources').some(ref => ref.tabId === tabId);

/**
 * Close a cluster's section: its tabs (asking first about anything that would be lost), its navigation tab —
 * which a plain close never removes — and its connection.
 */
export async function closeKubeCluster(clusterId: string): Promise<void> {
  // Its navigation tab is the section's own: a plain close never removes it, so it is dropped with the section.
  const others = () =>
    listKubeTabs().filter(t => t.kubeClusterId === clusterId && !isResourcesTab(t.id));
  const closable = others().map(t => t.id);
  if (closable.length > 0) await closeTabs(closable);

  // A guard may have kept a tab open: then the cluster stays too.
  if (others().length > 0) return;

  // The store forgets the connection in the same tick the tabs go, so nothing that is still reading can
  // find a cluster it would bring back; the worker is closed behind it.
  const closing = useKubeStore.getState().disconnect(clusterId);
  useKubeTreeStore.getState().forget(clusterId);
  useMetricsHistoryStore.getState().forget(clusterId);
  forgetPrometheusMemory(clusterId);
  forgetCachedObjects(clusterId);
  dropTabs(
    listKubeTabs()
      .filter(t => t.kubeClusterId === clusterId)
      .map(t => t.id)
  );
  await closing;
}
