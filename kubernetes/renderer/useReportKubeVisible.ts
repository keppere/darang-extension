import { useEffect } from 'react';
import { kubeApi } from './kube.api';
import { useKubeStore } from './kube.store';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-visible');

/**
 * Per-cluster mount counter: tracks how many mounted views in this window are displaying
 * each cluster. Tells the main process to heartbeat and track reachability only while at least
 * one view of that cluster is open and mounted.
 */
const clusterMountCounts = new Map<string, number>();

export function getClusterMountCount(clusterId: string): number {
  return clusterMountCounts.get(clusterId) ?? 0;
}

export function resetClusterMountCountsForTest(): void {
  clusterMountCounts.clear();
}

/**
 * Reports to the main process whether any view of `clusterId` is mounted in this window.
 * Idempotent across multiple tabs for the same cluster and safe under React StrictMode double mounts.
 * Also queries reachability on mount so a fresh mount / window does not start green if unreachable.
 */
export function useReportKubeVisible(clusterId: string | undefined): void {
  useEffect(() => {
    if (!clusterId) return;

    const currentCount = clusterMountCounts.get(clusterId) ?? 0;
    const nextCount = currentCount + 1;
    clusterMountCounts.set(clusterId, nextCount);

    let active = true;
    if (nextCount === 1) {
      if (typeof kubeApi?.setVisible === 'function') {
        void bestEffort(kubeApi.setVisible(clusterId, true), 'report cluster visible', log);
      }
      // First view of this cluster in the window: ask once so a new window does not start green. Later changes are pushed.
      if (typeof kubeApi?.reachabilityGet === 'function') {
        void bestEffort(
          kubeApi.reachabilityGet(clusterId).then(res => {
            if (active && res) useKubeStore.getState().setReachability(res);
          }),
          'read cluster reachability',
          log
        );
      }
    }

    return () => {
      active = false;
      const remaining = (clusterMountCounts.get(clusterId) ?? 1) - 1;
      if (remaining <= 0) {
        clusterMountCounts.delete(clusterId);
        if (typeof kubeApi?.setVisible === 'function') {
          void bestEffort(kubeApi.setVisible(clusterId, false), 'report cluster hidden', log);
        }
      } else {
        clusterMountCounts.set(clusterId, remaining);
      }
    };
  }, [clusterId]);
}
