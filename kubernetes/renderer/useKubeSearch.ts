import { useEffect, useState } from 'react';
import { kubeApi } from './kube.api';
import { useKubeStore } from './kube.store';
import type { KubeIndexHit } from '@ext/kubernetes/shared/types';

/** A pause in typing, as the rest of the launcher's search waits for. */
const DEBOUNCE_MS = 120;

/**
 * Objects of the saved clusters whose name, kind or namespace match the query, from the local index — so a
 * Deployment can be found whether or not its cluster is connected. Nothing is asked of a cluster, and nothing
 * at all when there is no cluster or no query.
 */
export function useKubeSearch(query: string, limit = 20): KubeIndexHit[] {
  const hasClusters = useKubeStore(s => s.clusters.length > 0);
  const [hits, setHits] = useState<KubeIndexHit[]>([]);
  const text = query.trim();
  const isSearching = hasClusters && !!text;

  // Nothing to search for forgets the last hits, so the next query does not start from them.
  if (!isSearching && hits.length > 0) setHits([]);

  useEffect(() => {
    if (!isSearching) return;
    let current = true;
    const wait = setTimeout(() => {
      kubeApi
        .indexSearch(text, limit)
        .then(found => current && setHits(found))
        .catch(() => current && setHits([]));
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [isSearching, text, limit]);

  return hits;
}
