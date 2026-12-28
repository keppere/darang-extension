// ──────────────────────────────────────────────
// ShardedView.tsx: the parts of a sharded cluster: balancer, shards, sharded collections, zones, databases and routers.
// ──────────────────────────────────────────────

import type { ReactNode } from 'react';
import { Button } from '@host/renderer/ui';
import type {
  ClusterBalancer,
  ShardedTopology,
  TopologyPart
} from '@ext/dialect-mongodb/shared/topologyOps';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn } from '../table/mongoTableRows';
import { countText, cutText, Problem, Section, SpreadBar, StateLabel } from './topologyParts';
import {
  CHUNKS_COLUMN,
  COLLECTION_COLUMNS,
  DATA_COLUMN,
  DATABASES_COLUMNS,
  ROUTER_COLUMNS,
  SHARD_COLUMNS,
  topologyRowId,
  ZONE_COLUMNS,
  type CollectionRow,
  type TopologyRow,
  type TopologyRows
} from './topologyRows';
import type { CollectionRowsReading } from './useTopologyRows';

export interface ShardedViewProps {
  readonly topology: ShardedTopology;
  readonly rows: TopologyRows;
  readonly measuring: Omit<CollectionRowsReading, 'rows'>;
  readonly isConnected: boolean;
  readonly filter: string;
  readonly onOpen: (row: TopologyRow) => void;
  readonly onSelect: (row: TopologyRow) => void;
}

export function ShardedView(props: ShardedViewProps) {
  const { topology, rows, measuring, isConnected } = props;
  const { balancer, shards, collections, zones, databases, routers } = topology;
  return (
    <div data-testid="mongo-topology-sharded" className="flex flex-col gap-6">
      <Section testId="mongo-topology-balancer" title="Balancer" problem={problemOf(balancer)}>
        {balancer.kind === 'read' && <Balancer balancer={balancer.value} />}
      </Section>
      <PartTable
        {...props}
        testId="mongo-topology-shards"
        title="Shards"
        part={shards}
        note={shards.kind === 'read' ? countText(shards.value.length) : undefined}
        rows={rows.shards}
        columns={SHARD_COLUMNS}
        emptyText="This cluster has no shards."
      />
      <PartTable
        {...props}
        testId="mongo-topology-collections"
        title="Sharded collections"
        part={collections}
        note={collections.kind === 'read' ? cutText(collections.value) : undefined}
        rows={rows.collections}
        columns={COLLECTION_COLUMNS}
        cellIcon={spreadIcon}
        emptyText="No collection is sharded."
      >
        {collections.kind === 'read' && collections.value.chunksProblem && (
          <Problem>{collections.value.chunksProblem}</Problem>
        )}
        {measuring.error && <Problem>The data could not be measured. {measuring.error}</Problem>}
        {measuring.onMeasureAll && (
          <div className="text-text-secondary flex items-center gap-2 text-xs">
            The data of the first {countText(measuring.measuredCount)} is measured.
            <Button
              variant="secondary"
              size="sm"
              data-testid="mongo-topology-measure-all"
              disabled={!isConnected}
              onClick={measuring.onMeasureAll}
            >
              Measure All {countText(rows.collections.length)}
            </Button>
          </div>
        )}
      </PartTable>
      <PartTable
        {...props}
        testId="mongo-topology-zones"
        title="Zones"
        part={zones}
        note={zones.kind === 'read' && zones.value.isCut ? 'Not all ranges are listed' : undefined}
        rows={rows.zones}
        columns={ZONE_COLUMNS}
        emptyText="This cluster has no zones."
      />
      <PartTable
        {...props}
        testId="mongo-topology-databases"
        title="Databases by primary shard"
        part={databases}
        note={databases.kind === 'read' ? cutText(databases.value) : undefined}
        rows={rows.databases}
        columns={DATABASES_COLUMNS}
        emptyText="This cluster has no databases yet."
      />
      <PartTable
        {...props}
        testId="mongo-topology-routers"
        title="Routers"
        part={routers}
        note={routers.kind === 'read' ? cutText(routers.value, 'latest') : undefined}
        rows={rows.routers}
        columns={ROUTER_COLUMNS}
        emptyText="No router has reported."
      />
    </div>
  );
}

const problemOf = (part: TopologyPart<unknown>) =>
  part.kind === 'refused' ? part.problem : undefined;

function spreadIcon({ shares, isMeasuring }: CollectionRow, column: string): ReactNode {
  if (column === CHUNKS_COLUMN && shares.some(({ chunks }) => chunks !== undefined)) {
    return <SpreadBar shares={shares.map(({ chunkShare }) => chunkShare)} of="chunks" />;
  }
  if (column !== DATA_COLUMN || isMeasuring) return null;
  if (!shares.some(({ dataBytes }) => dataBytes !== undefined)) return null;
  return <SpreadBar shares={shares.map(({ dataShare }) => dataShare)} of="data" />;
}

interface PartTableProps<T extends TopologyRow> extends Pick<
  ShardedViewProps,
  'filter' | 'onOpen' | 'onSelect'
> {
  readonly testId: string;
  readonly title: string;
  readonly part: TopologyPart<unknown>;
  readonly note: string | undefined;
  readonly rows: readonly T[];
  readonly columns: readonly MongoColumn<T>[];
  readonly cellIcon?: (row: T, column: string) => ReactNode;
  readonly emptyText: string;
  readonly children?: ReactNode;
}

function PartTable<T extends TopologyRow>({
  testId,
  title,
  part,
  note,
  rows,
  columns,
  cellIcon,
  filter,
  emptyText,
  onOpen,
  onSelect,
  children
}: PartTableProps<T>) {
  return (
    <Section testId={testId} title={title} note={note} problem={problemOf(part)}>
      <MongoTable
        tableKey={testId}
        testId={`${testId}-list`}
        rows={rows}
        rowId={topologyRowId}
        columns={columns}
        filter={filter}
        isEmbedded
        onOpen={onOpen}
        onSelect={onSelect}
        cellIcon={cellIcon}
        emptyText={emptyText}
      />
      {children}
    </Section>
  );
}

function Balancer({ balancer }: { readonly balancer: ClusterBalancer }) {
  const { isOn, isRunning, window } = balancer;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      <StateLabel tone={isOn ? 'good' : 'attention'}>{isOn ? 'On' : 'Off'}</StateLabel>
      <span className="text-text-secondary">
        {isRunning === undefined
          ? 'Whether it is running now is not known'
          : isRunning
            ? 'Running now'
            : 'Not running now'}
      </span>
      {window && (
        <span className="text-text-secondary">
          Only between {window.start} and {window.stop}
        </span>
      )}
    </div>
  );
}
