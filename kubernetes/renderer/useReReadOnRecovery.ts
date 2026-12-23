import { useEffect, useEffectEvent, useRef } from 'react';
import { useKubeStore } from './kube.store';

/**
 * When a cluster that was not reachable answers again, triggers `refresh` ONCE after a random jitter of 0 to 3
 * seconds. Avoids a burst of re-reads slamming a cluster that has just recovered. Disconnecting the cluster is not
 * a recovery: nothing is read then. An injectable `randomFn` allows deterministic testing.
 */
export function useReReadOnRecovery(
  clusterId: string | undefined,
  refresh: () => void | Promise<void>,
  randomFn: () => number = Math.random
): void {
  const connection = useKubeStore(s => (clusterId ? s.connections[clusterId] : undefined));
  const connected = connection?.state === 'connected';
  const isDown = connected && connection?.reachable?.ok === false;

  const wasDownRef = useRef(isDown);
  const prevClusterRef = useRef(clusterId);
  const runRefresh = useEffectEvent(() => refresh());
  const drawJitter = useEffectEvent(() => randomFn());

  useEffect(() => {
    // A different cluster, or one that was disconnected: start over without reading anything.
    if (prevClusterRef.current !== clusterId || !connected) {
      prevClusterRef.current = clusterId;
      wasDownRef.current = isDown;
      return;
    }

    if (wasDownRef.current && !isDown) {
      wasDownRef.current = false;
      const jitterMs = Math.max(0, Math.min(3000, drawJitter() * 3000));
      const timer = setTimeout(() => {
        void runRefresh();
      }, jitterMs);
      return () => clearTimeout(timer);
    }

    wasDownRef.current = isDown;
  }, [clusterId, connected, isDown]);
}
