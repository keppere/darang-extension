// ──────────────────────────────────────────────
// The Topology tab of a connection: what kind of server it leads to, and how that is set up. It only reads.
// ──────────────────────────────────────────────

import { Network, RefreshCw } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { Button, LogoLoader, Select } from '@host/renderer/ui';
import type { MongoTopology } from '@ext/dialect-mongodb/shared/topologyOps';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { ReplicaSetView } from './ReplicaSetView';
import { ShardedView } from './ShardedView';
import { MONGO_TOPOLOGY_TAB_KIND } from './topologyTabKind';
import { useTopology } from './useTopology';

const REFRESH_OPTIONS = [
  { value: 0, label: 'Refresh by hand' },
  { value: 5, label: 'Every 5 seconds' },
  { value: 10, label: 'Every 10 seconds' },
  { value: 30, label: 'Every 30 seconds' },
  { value: 60, label: 'Every minute' }
];

function headline(topology: MongoTopology): string {
  switch (topology.kind) {
    case 'standalone':
      return `Standalone server, MongoDB ${topology.version}`;
    case 'replicaSet':
      return `Replica set ${topology.name}, MongoDB ${topology.version}`;
    case 'sharded':
      return `Sharded cluster, MongoDB ${topology.version}`;
    default:
      return topology satisfies never;
  }
}

export function MongoTopologyTab({
  tabId,
  isActive,
  payload: { connectionId, refreshSecs = 0 }
}: TabViewProps<'mongo-topology'>) {
  const reading = useTopology(connectionId, { isActive, refreshSecs });
  const { topology, readAtMs, error, isConnected, isLoading, reload } = reading;
  // A read that nobody asked for just now does not show on the button.
  const isAwaited = isLoading && topology !== undefined && refreshSecs === 0;

  const setRefresh = (seconds: number) =>
    updateTabPayload(tabId, MONGO_TOPOLOGY_TAB_KIND, previous => ({
      ...previous,
      refreshSecs: seconds || undefined
    }));

  return (
    <div data-testid="mongo-topology-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <div className="border-border-subtle flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <Network size={14} className="text-accent shrink-0" aria-hidden="true" />
        <h2
          data-testid="mongo-topology-headline"
          className="text-text-primary m-0 min-w-0 truncate text-sm font-semibold"
        >
          {topology ? headline(topology) : 'Topology'}
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {readAtMs !== undefined && (
            <span className="text-text-muted text-xs whitespace-nowrap tabular-nums">
              Read at {new Date(readAtMs).toLocaleTimeString()}
            </span>
          )}
          <div className="w-40">
            <Select
              size="sm"
              aria-label="Automatic refresh"
              data-testid="mongo-topology-interval"
              options={REFRESH_OPTIONS}
              value={refreshSecs}
              onChange={event => setRefresh(Number(event.target.value))}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-topology-refresh"
            loading={isAwaited}
            disabled={!isConnected || isAwaited}
            onClick={reload}
          >
            <RefreshCw size={13} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>
      {topology && !isConnected && (
        <Notice testId="mongo-topology-disconnected" tone="warning">
          Disconnected. This was read before.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {topology && isConnected && error && (
        <Notice testId="mongo-topology-error" tone="error">
          {error} This was read before.
        </Notice>
      )}
      <div className="min-h-0 flex-1 overflow-auto" aria-busy={isLoading}>
        {topology ? (
          <div className="p-4">
            <TopologyView
              connectionId={connectionId}
              isConnected={isConnected}
              topology={topology}
            />
          </div>
        ) : (
          <NoTopology
            connectionId={connectionId}
            isConnected={isConnected}
            error={isLoading ? undefined : error}
            onRetry={reload}
          />
        )}
      </div>
    </div>
  );
}

function TopologyView({
  connectionId,
  isConnected,
  topology
}: {
  readonly connectionId: string;
  readonly isConnected: boolean;
  readonly topology: MongoTopology;
}) {
  switch (topology.kind) {
    case 'standalone':
      return (
        <p data-testid="mongo-topology-standalone" className="text-text-primary m-0 text-sm">
          <span className="font-mono">{topology.host}</span> is a standalone server that runs
          MongoDB {topology.version}. It has no other members and no shards, so its data is on this
          one server.
        </p>
      );
    case 'replicaSet':
      return <ReplicaSetView topology={topology} />;
    case 'sharded':
      return (
        <ShardedView connectionId={connectionId} isConnected={isConnected} topology={topology} />
      );
    default:
      return topology satisfies never;
  }
}

function NoTopology({
  connectionId,
  isConnected,
  error,
  onRetry
}: {
  readonly connectionId: string;
  readonly isConnected: boolean;
  readonly error: string | undefined;
  readonly onRetry: () => void;
}) {
  if (!isConnected) {
    return (
      <CentredMessage testId="mongo-topology-disconnected" title="Not connected">
        <ConnectButton connectionId={connectionId} />
      </CentredMessage>
    );
  }
  if (error) {
    return (
      <CentredMessage testId="mongo-topology-error" title="The topology could not be read">
        <p role="alert" className="text-error m-0 max-w-xl break-words">
          {error}
        </p>
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </CentredMessage>
    );
  }
  return (
    <div className="flex h-full items-center justify-center" data-testid="mongo-topology-loading">
      <LogoLoader size="md" />
    </div>
  );
}
