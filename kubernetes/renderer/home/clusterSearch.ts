import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';
import { environmentWords, includesQuery } from '@host/renderer/homeSearch';
import { clusterMatchesText } from '../clusterMatch';

/**
 * Free-text search over a Kubernetes cluster on Home: name, API server address, kubeconfig context, environment, or the
 * word "kubernetes" (also "k8s", so typing "k", "kube" or "k8s" lists every cluster).
 */
export function clusterMatchesQuery(cluster: KubeClusterConfig, rawQuery: string): boolean {
  const query = rawQuery.toLowerCase().trim();
  if (!query) return true;
  return (
    clusterMatchesText(cluster, query) ||
    includesQuery(environmentWords(cluster.environment), query) ||
    'kubernetes'.startsWith(query) ||
    'k8s'.startsWith(query)
  );
}
