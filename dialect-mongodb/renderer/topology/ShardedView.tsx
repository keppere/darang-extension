// ──────────────────────────────────────────────
// ShardedView.tsx: the parts of a sharded cluster: balancer, shards, sharded collections, zones, databases and routers.
// ──────────────────────────────────────────────

import { Badge } from '@host/renderer/ui';
import {
  durationText,
  type ClusterBalancer,
  type ClusterDatabase,
  type ClusterRouter,
  type ClusterShard,
  type ClusterZone,
  type ShardedTopology,
  type TopologyPart
} from '@ext/dialect-mongodb/shared/topologyOps';
import { ShardedCollectionList } from './ShardedCollectionList';
import {
  CELL_CLASS,
  countText,
  cutText,
  DataTable,
  LongName,
  ROW_CLASS,
  Section,
  StateLabel,
  timeText,
  UNKNOWN
} from './topologyParts';

const problemOf = (part: TopologyPart<unknown>) =>
  part.kind === 'refused' ? part.problem : undefined;

export function ShardedView({
  connectionId,
  isConnected,
  topology
}: {
  readonly connectionId: string;
  readonly isConnected: boolean;
  readonly topology: ShardedTopology;
}) {
  const { balancer, shards, collections, zones, databases, routers } = topology;
  return (
    <div data-testid="mongo-topology-sharded" className="flex flex-col gap-6">
      <Section testId="mongo-topology-balancer" title="Balancer" problem={problemOf(balancer)}>
        {balancer.kind === 'read' && <Balancer balancer={balancer.value} />}
      </Section>
      <Section
        testId="mongo-topology-shards"
        title="Shards"
        note={shards.kind === 'read' ? countText(shards.value.length) : undefined}
        problem={problemOf(shards)}
      >
        {shards.kind === 'read' && <Shards shards={shards.value} />}
      </Section>
      <Section
        testId="mongo-topology-collections"
        title="Sharded collections"
        note={collections.kind === 'read' ? cutText(collections.value) : undefined}
        problem={problemOf(collections)}
      >
        {collections.kind === 'read' && (
          <ShardedCollectionList
            connectionId={connectionId}
            isConnected={isConnected}
            collections={collections.value}
            shardNames={shards.kind === 'read' ? shards.value.map(({ name }) => name) : []}
          />
        )}
      </Section>
      <Section
        testId="mongo-topology-zones"
        title="Zones"
        note={zones.kind === 'read' && zones.value.isCut ? 'Not all ranges are listed' : undefined}
        problem={problemOf(zones)}
      >
        {zones.kind === 'read' && <Zones zones={zones.value.zones} />}
      </Section>
      <Section
        testId="mongo-topology-databases"
        title="Databases by primary shard"
        note={databases.kind === 'read' ? cutText(databases.value) : undefined}
        problem={problemOf(databases)}
      >
        {databases.kind === 'read' && <Databases databases={databases.value.items} />}
      </Section>
      <Section
        testId="mongo-topology-routers"
        title="Routers"
        note={routers.kind === 'read' ? cutText(routers.value, 'latest') : undefined}
        problem={problemOf(routers)}
      >
        {routers.kind === 'read' && <Routers routers={routers.value.items} />}
      </Section>
    </div>
  );
}

function Nothing({ children }: { readonly children: string }) {
  return <p className="text-text-secondary m-0 text-xs">{children}</p>;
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

function Shards({ shards }: { readonly shards: readonly ClusterShard[] }) {
  return (
    <DataTable headings={['Shard', 'State', 'Replica set', 'Members', 'Zones']}>
      {shards.map(({ name, replicaSet, hosts, zones, isDraining }) => (
        <tr key={name} data-testid="mongo-topology-shard" data-shard={name} className={ROW_CLASS}>
          <th scope="row" className={`${CELL_CLASS} text-text-primary font-mono font-normal`}>
            {name}
          </th>
          <td className={CELL_CLASS}>
            <StateLabel tone={isDraining ? 'attention' : 'good'}>
              {isDraining ? 'Being removed' : 'In use'}
            </StateLabel>
          </td>
          <td className={`${CELL_CLASS} text-text-secondary font-mono`}>{replicaSet ?? UNKNOWN}</td>
          <td className={`${CELL_CLASS} text-text-secondary font-mono`}>
            {hosts.map(host => (
              <div key={host}>
                <LongName>{host}</LongName>
              </div>
            ))}
          </td>
          <td className={`${CELL_CLASS} text-text-secondary`}>{zones.join(', ') || UNKNOWN}</td>
        </tr>
      ))}
    </DataTable>
  );
}

function Zones({ zones }: { readonly zones: readonly ClusterZone[] }) {
  if (zones.length === 0) return <Nothing>This cluster has no zones.</Nothing>;
  return (
    <DataTable headings={['Zone', 'Shards', 'Ranges']}>
      {zones.map(({ name, shards, ranges }) => (
        <tr key={name} data-testid="mongo-topology-zone" className={ROW_CLASS}>
          <th scope="row" className={`${CELL_CLASS} text-text-primary font-mono font-normal`}>
            {name}
          </th>
          <td className={`${CELL_CLASS} text-text-secondary font-mono`}>
            {shards.join(', ') || 'none'}
          </td>
          <td className={`${CELL_CLASS} text-text-secondary`}>
            {ranges.length === 0 && 'none'}
            {ranges.map(({ namespace, count }) => (
              <div key={namespace}>
                <LongName>{namespace}</LongName>: {countText(count)}
              </div>
            ))}
          </td>
        </tr>
      ))}
    </DataTable>
  );
}

function Databases({ databases }: { readonly databases: readonly ClusterDatabase[] }) {
  if (databases.length === 0) return <Nothing>This cluster has no databases yet.</Nothing>;
  const byShard = new Map<string, string[]>();
  for (const { name, primaryShard } of databases) {
    byShard.set(primaryShard, [...(byShard.get(primaryShard) ?? []), name]);
  }
  const shards = [...byShard].sort(([a], [b]) => (a < b ? -1 : 1));
  return (
    <DataTable headings={['Primary shard', 'Databases']}>
      {shards.map(([shard, names]) => (
        <tr key={shard} data-testid="mongo-topology-databases-of" className={ROW_CLASS}>
          <th scope="row" className={`${CELL_CLASS} text-text-primary font-mono font-normal`}>
            {shard}
          </th>
          <td className={`${CELL_CLASS} text-text-secondary font-mono wrap-anywhere`}>
            {names.join(', ')}
          </td>
        </tr>
      ))}
    </DataTable>
  );
}

function Routers({ routers }: { readonly routers: readonly ClusterRouter[] }) {
  return (
    <DataTable headings={['Router', 'State', 'Version', 'Uptime', 'Last report']}>
      {routers.map(({ host, version, isAlive, uptimeSecs, lastSeenMs }) => (
        <tr key={host} data-testid="mongo-topology-router" className={ROW_CLASS}>
          <th scope="row" className={`${CELL_CLASS} text-text-primary font-mono font-normal`}>
            {host}
          </th>
          <td className={CELL_CLASS}>
            {isAlive ? (
              <StateLabel tone="good">Running</StateLabel>
            ) : (
              <StateLabel tone="unknown">No longer reports</StateLabel>
            )}
          </td>
          <td className={`${CELL_CLASS} text-text-secondary`}>
            {version ? <Badge>{version}</Badge> : UNKNOWN}
          </td>
          <td className={`${CELL_CLASS} text-text-secondary whitespace-nowrap tabular-nums`}>
            {uptimeSecs === undefined ? UNKNOWN : durationText(uptimeSecs)}
          </td>
          <td className={`${CELL_CLASS} text-text-secondary whitespace-nowrap tabular-nums`}>
            {lastSeenMs === undefined ? UNKNOWN : timeText(lastSeenMs)}
          </td>
        </tr>
      ))}
    </DataTable>
  );
}
