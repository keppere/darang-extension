import { useEffect, useState } from 'react';
import { kubeApi } from './kube.api';

/**
 * The namespaces a cluster has, for a picker. Empty (not an error) when the account may not list them; the
 * answer for a cluster that was closed meanwhile is dropped.
 */
export function useKubeNamespaces(clusterId: string): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!clusterId) return;
    let current = true;
    kubeApi
      .namespaces(clusterId)
      .then(list => {
        if (current) setNames(list);
      })
      .catch(() => {
        if (current) setNames([]);
      });
    return () => {
      current = false;
    };
  }, [clusterId]);
  return names;
}

/**
 * The namespace a form starts on: the one the cluster opens on (its connection's namespace), else `default`, else
 * the first there is. `undefined` while the list is not known.
 */
export function pickNamespace(namespaces: string[], preferred?: string): string | undefined {
  if (namespaces.length === 0) return undefined;
  if (preferred && namespaces.includes(preferred)) return preferred;
  return namespaces.includes('default') ? 'default' : namespaces[0];
}
