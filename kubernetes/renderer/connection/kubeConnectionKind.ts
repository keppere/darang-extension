import type { ConnectionKindDef } from '@host/renderer/connectionKinds';
import { useKubeStore } from '../kube.store';
import { KUBE_KIND, kubeFromCluster } from './kubeKind';

/** Kubernetes clusters in the connection dialog: the kind and its saved clusters. */
export const kubeConnectionKind: ConnectionKindDef<'kubernetes'> = {
  kind: KUBE_KIND,
  loadSaved: id => {
    const cluster = useKubeStore.getState().clusters.find(c => c.id === id);
    return cluster ? kubeFromCluster(cluster) : undefined;
  }
};
