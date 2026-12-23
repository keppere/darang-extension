import { TriangleAlert } from 'lucide-react';
import { useKubeStore } from '../kube.store';

export interface KubeReachabilityBannerProps {
  clusterId?: string;
}

/**
 * A thin banner rendered at the top of every open tab of a cluster that is not reachable.
 * Shows "<cluster name> is not reachable since hh:mm. Showing what was last read."
 * Automatically disappears as soon as reachability is restored.
 */
export function KubeReachabilityBanner({ clusterId }: KubeReachabilityBannerProps) {
  const cluster = useKubeStore(s =>
    clusterId ? s.clusters.find(c => c.id === clusterId) : undefined
  );
  const connection = useKubeStore(s => (clusterId ? s.connections[clusterId] : undefined));

  const isConnected = connection?.state === 'connected';
  const reachable = connection?.reachable;
  const isUnreachable = isConnected && reachable?.ok === false;

  if (!isUnreachable || !reachable) {
    return null;
  }

  const timeStr = reachable.since
    ? new Date(reachable.since).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      })
    : '';

  const clusterName = cluster?.name ?? 'Cluster';

  return (
    <div
      role="status"
      className="bg-error-subtle border-error-border text-text-primary flex shrink-0 items-center gap-2 border-b px-4 py-1.5 text-xs"
    >
      <TriangleAlert size={14} className="text-error shrink-0" aria-hidden="true" />
      <span>
        <strong className="font-semibold">{clusterName}</strong> is not reachable
        {timeStr ? ` since ${timeStr}` : ''}. Showing what was last read.
      </span>
    </div>
  );
}
