import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

/**
 * Whether a saved cluster answers a typed query: its name, its API server address or its kubeconfig context.
 * Shared by Home's search and the launcher's, so a cluster is found by the same words in both.
 */
export function clusterMatchesText(
  cluster: Pick<KubeClusterConfig, 'name' | 'serverUrl' | 'contextName'>,
  rawQuery: string
): boolean {
  const query = rawQuery.toLowerCase().trim();
  if (!query) return true;
  return [cluster.name, cluster.serverUrl, cluster.contextName].some(v =>
    (v ?? '').toLowerCase().includes(query)
  );
}
