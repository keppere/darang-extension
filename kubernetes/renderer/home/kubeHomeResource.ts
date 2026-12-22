import type { HomeResourceDef } from '@host/renderer/homeResources';
import { useKubeStore } from '../kube.store';
import { KubeClusterCard } from './KubeClusterCard';

/** Saved clusters on Home: a card each, connected clusters first. */
export const kubeHomeResource: HomeResourceDef = {
  connectedIds: () =>
    Object.entries(useKubeStore.getState().connections)
      .filter(([, connection]) => connection?.state === 'connected')
      .map(([id]) => id),
  Card: KubeClusterCard
};
