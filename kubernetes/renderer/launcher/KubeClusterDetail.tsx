import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

/** A saved cluster in the launcher's preview: its name, address and context. */
export function KubeClusterDetail({
  cluster,
  connected = false
}: {
  cluster: KubeClusterConfig;
  connected?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-text-primary text-sm font-semibold">{cluster.name}</div>
      <div className="text-text-muted font-mono text-xs">{cluster.serverUrl}</div>
      <div className="text-text-muted text-xs">
        Context {cluster.contextName}
        {connected ? ' · connected' : ''}
      </div>
    </div>
  );
}
