import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';
import type { KindItem, KindItemsDef } from '@host/renderer/kindItems';
import { useKubeStore } from './kube.store';
import { clusterMatchesQuery } from './home/clusterSearch';

function toItem(cluster: KubeClusterConfig): KindItem {
  return {
    id: cluster.id,
    name: cluster.name,
    detail: cluster.serverUrl,
    projects: cluster.projects,
    environment: cluster.environment,
    readOnly: cluster.readOnly,
    locked: cluster.decryptionRequired,
    matches: query => clusterMatchesQuery(cluster, query)
  };
}

let cached: { clusters: KubeClusterConfig[]; items: readonly KindItem[] } | undefined;

/** The saved clusters, for Home and the assistant: the same list until the clusters change. */
export const kubeKindItems: KindItemsDef = {
  getItems: () => {
    const clusters = useKubeStore.getState().clusters;
    if (cached?.clusters !== clusters) cached = { clusters, items: clusters.map(toItem) };
    return cached.items;
  },
  subscribe: onChange => useKubeStore.subscribe(onChange),
  load: () => useKubeStore.getState().load(),
  setProjects: async (id, projects) => {
    const { clusters, update } = useKubeStore.getState();
    const cluster = clusters.find(c => c.id === id);
    // Only the project list is sent, so the saved credentials are kept.
    if (cluster) await update({ id, name: cluster.name, projects });
  }
};
