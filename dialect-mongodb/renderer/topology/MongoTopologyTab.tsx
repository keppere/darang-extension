// ──────────────────────────────────────────────
// The Topology tab of a connection: what kind of server it leads to, and how that is set up. It only reads.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { Button, LogoLoader } from '@host/renderer/ui';
import type { MongoTopology } from '@ext/dialect-mongodb/shared/topologyOps';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { MONGO_INSIGHTS_TAB_KIND, openServerTab } from '../insights/insightsTabKinds';
import { ReadingFooter } from '../table/ReadingFooter';
import { FilterBox, ScreenBar } from '../table/ScreenBar';
import { useOpenRow } from '../table/useOpenRow';
import { WithDrawer } from '../table/WithDrawer';
import { ReplicaSetView } from './ReplicaSetView';
import { ShardedView, type ShardedViewProps } from './ShardedView';
import { TopologyRowDetails } from './TopologyRowDetails';
import { rowTitle, topologyRowId, type TopologyRow } from './topologyRows';
import { MONGO_TOPOLOGY_TAB_KIND } from './topologyTabKind';
import { useTopology } from './useTopology';
import { useTopologyRows } from './useTopologyRows';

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
  payload: { connectionId, database, refreshSecs = 0 }
}: TabViewProps<'mongo-topology'>) {
  const reading = useTopology(connectionId, { isActive, refreshSecs });
  const { topology, error, isConnected, isLoading, reload } = reading;
  const { rows, ...measuring } = useTopologyRows(connectionId, topology);
  const allRows = useMemo<TopologyRow[]>(() => Object.values(rows).flat(), [rows]);
  const [filter, setFilter] = useState('');
  const { row, open, select, close } = useOpenRow(allRows, topologyRowId);

  return (
    <div data-testid="mongo-topology-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <ScreenBar>
        <h2
          data-testid="mongo-topology-headline"
          className="text-text-primary m-0 min-w-0 shrink-0 truncate text-xs font-semibold"
        >
          {topology ? headline(topology) : 'Topology'}
        </h2>
        <FilterBox
          label="Filter rows"
          testId="mongo-topology-filter"
          value={filter}
          onChange={setFilter}
        />
        {database !== undefined && (
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-topology-insights"
            onClick={() => openServerTab(MONGO_INSIGHTS_TAB_KIND, connectionId, database)}
          >
            <Activity size={13} aria-hidden="true" />
            Insights
          </Button>
        )}
      </ScreenBar>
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
      <WithDrawer
        drawer={row && { title: rowTitle(row), body: <TopologyRowDetails row={row} /> }}
        onClose={close}
      >
        <div className="min-h-0 flex-1 overflow-auto" aria-busy={isLoading}>
          {topology ? (
            <div className="p-3">
              <TopologyView
                topology={topology}
                rows={rows}
                measuring={measuring}
                isConnected={isConnected}
                filter={filter}
                onOpen={open}
                onSelect={select}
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
        <ReadingFooter
          testId="mongo-topology"
          reading={reading}
          refreshSecs={refreshSecs}
          shortestSecs={5}
          onRefreshSecs={seconds =>
            updateTabPayload(tabId, MONGO_TOPOLOGY_TAB_KIND, previous => ({
              ...previous,
              refreshSecs: seconds || undefined
            }))
          }
          onReload={reload}
        />
      </WithDrawer>
    </div>
  );
}

function TopologyView({
  topology,
  ...props
}: Omit<ShardedViewProps, 'topology'> & { readonly topology: MongoTopology }) {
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
      return <ReplicaSetView {...props} topology={topology} rows={props.rows.members} />;
    case 'sharded':
      return <ShardedView {...props} topology={topology} />;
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
