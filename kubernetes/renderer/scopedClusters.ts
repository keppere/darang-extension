import { useMemo } from 'react';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';
import { useInSelectedWorkspace } from '@host/renderer/workspaceScope';
import { useKubeStore } from './kube.store';

/** The saved clusters the selected workspace holds. */
export function useScopedKubeClusters(): KubeClusterConfig[] {
  const clusters = useKubeStore(s => s.clusters);
  const inWorkspace = useInSelectedWorkspace();
  return useMemo(() => clusters.filter(c => inWorkspace(c.projects)), [clusters, inWorkspace]);
}

/** The clusters to offer in a picker: the selected workspace's, plus the one already chosen. */
export function useScopedKubeClustersKeeping(
  chosen: string | null | undefined
): KubeClusterConfig[] {
  const clusters = useKubeStore(s => s.clusters);
  const inWorkspace = useInSelectedWorkspace();
  return useMemo(
    () => clusters.filter(c => c.id === chosen || inWorkspace(c.projects)),
    [clusters, inWorkspace, chosen]
  );
}
