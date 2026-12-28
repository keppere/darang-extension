// ──────────────────────────────────────────────
// topologyRows.ts: the members, shards, collections, zones, databases and routers of a topology as rows of tables.
// ──────────────────────────────────────────────

import { formatBytesKB } from '@host/renderer/platform';
import {
  durationText,
  shardShares,
  type ClusterRouter,
  type ClusterShard,
  type ClusterZone,
  type MongoShardDataResult,
  type MongoTopology,
  type ReplicaMember,
  type ShardedCollection,
  type ShardShare
} from '@ext/dialect-mongodb/shared/topologyOps';
import type { MongoColumn, Tone } from '../table/mongoTableRows';
import { countText, percentText, timeText } from './topologyParts';

export type MemberRow = { readonly kind: 'member'; readonly hasStatus: boolean } & ReplicaMember;
export type ShardRow = { readonly kind: 'shard' } & ClusterShard;
export type CollectionRow = {
  readonly kind: 'collection';
  readonly shares: readonly ShardShare[];
  readonly dataProblem?: string;
  readonly isMeasuring: boolean;
} & ShardedCollection;
export type ZoneRow = { readonly kind: 'zone' } & ClusterZone;
export interface DatabasesRow {
  readonly kind: 'databases';
  readonly primaryShard: string;
  readonly names: readonly string[];
}
export type RouterRow = { readonly kind: 'router' } & ClusterRouter;
export type TopologyRow = MemberRow | ShardRow | CollectionRow | ZoneRow | DatabasesRow | RouterRow;

export interface TopologyRows {
  readonly members: readonly MemberRow[];
  readonly shards: readonly ShardRow[];
  readonly collections: readonly CollectionRow[];
  readonly zones: readonly ZoneRow[];
  readonly databases: readonly DatabasesRow[];
  readonly routers: readonly RouterRow[];
}

export function rowTitle(row: TopologyRow): string {
  switch (row.kind) {
    case 'member':
    case 'router':
      return row.host;
    case 'collection':
      return `${row.database}.${row.collection}`;
    case 'databases':
      return row.primaryShard;
    case 'shard':
    case 'zone':
      return row.name;
    default:
      return row satisfies never;
  }
}

export const topologyRowId = (row: TopologyRow) => `${row.kind}/${rowTitle(row)}`;

const NO_ROWS: TopologyRows = {
  members: [],
  shards: [],
  collections: [],
  zones: [],
  databases: [],
  routers: []
};

type DataOf = (
  collection: ShardedCollection
) => MongoShardDataResult['collections'][number] | undefined;

export function topologyRows(
  topology: MongoTopology | undefined,
  dataOf: DataOf,
  isMeasuring: (collection: ShardedCollection) => boolean
): TopologyRows {
  if (topology?.kind === 'replicaSet') {
    const hasStatus = !topology.statusProblem;
    return {
      ...NO_ROWS,
      members: topology.members.map(member => ({ kind: 'member', hasStatus, ...member }))
    };
  }
  if (topology?.kind !== 'sharded') return NO_ROWS;
  const { shards, collections, zones, databases, routers } = topology;
  const shardNames = shards.kind === 'read' ? shards.value.map(({ name }) => name) : [];
  return {
    members: [],
    shards: shards.kind === 'read' ? shards.value.map(shard => ({ kind: 'shard', ...shard })) : [],
    collections:
      collections.kind === 'read'
        ? collections.value.items.map(collection => {
            const data = dataOf(collection);
            return {
              kind: 'collection',
              ...collection,
              shares: shardShares(
                shardNames,
                collection.chunks,
                data?.kind === 'read' ? data.value : undefined
              ),
              dataProblem: data?.kind === 'refused' ? data.problem : undefined,
              isMeasuring: !data && isMeasuring(collection)
            };
          })
        : [],
    zones: zones.kind === 'read' ? zones.value.zones.map(zone => ({ kind: 'zone', ...zone })) : [],
    databases: databases.kind === 'read' ? databasesByShard(databases.value.items) : [],
    routers:
      routers.kind === 'read'
        ? routers.value.items.map(router => ({ kind: 'router', ...router }))
        : []
  };
}

function databasesByShard(
  databases: readonly { readonly name: string; readonly primaryShard: string }[]
): DatabasesRow[] {
  const byShard = new Map<string, string[]>();
  for (const { name, primaryShard } of databases) {
    const names = byShard.get(primaryShard);
    if (names) names.push(name);
    else byShard.set(primaryShard, [name]);
  }
  return [...byShard]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([primaryShard, names]) => ({ kind: 'databases', primaryShard, names }));
}

const listText = (items: readonly string[]) => items.join(', ') || undefined;
const numberText = (count: number | undefined) =>
  count === undefined ? undefined : countText(count);
const timeSpan = (seconds: number | undefined) =>
  seconds === undefined ? undefined : durationText(seconds);

// ── Members of a replica set ──

const MEMBER_STATES: ReadonlyMap<string, { readonly text: string; readonly tone: Tone }> = new Map([
  ['PRIMARY', { text: 'Primary', tone: 'success' }],
  ['SECONDARY', { text: 'Secondary', tone: 'success' }],
  ['ARBITER', { text: 'Arbiter', tone: 'success' }],
  ['STARTUP', { text: 'Starting', tone: 'warning' }],
  ['STARTUP2', { text: 'Copying the data', tone: 'warning' }],
  ['RECOVERING', { text: 'Recovering', tone: 'warning' }],
  ['ROLLBACK', { text: 'Rolling back', tone: 'warning' }],
  ['REMOVED', { text: 'Removed', tone: 'warning' }],
  ['DOWN', { text: 'Down', tone: 'error' }]
]);
const STATE_TONES = new Map([...MEMBER_STATES.values()].map(({ text, tone }) => [text, tone]));

export function memberState({ state }: ReplicaMember): string {
  if (state === undefined) return 'Not known';
  return MEMBER_STATES.get(state)?.text ?? state;
}

const NOT_REACHABLE = 'Not reachable';

/** Nothing without the status of the set: a member is not called healthy when nobody asked it. */
export function memberHealth({ hasStatus, isReachable }: MemberRow): string | undefined {
  if (!hasStatus) return undefined;
  return isReachable ? 'Reachable' : NOT_REACHABLE;
}

export const MEMBER_COLUMNS: readonly MongoColumn<MemberRow>[] = [
  { name: 'Member', text: ({ host }) => host },
  { name: 'State', text: memberState, tone: text => STATE_TONES.get(text) ?? 'muted' },
  {
    name: 'Health',
    text: memberHealth,
    tone: text => (text === NOT_REACHABLE ? 'error' : 'neutral')
  },
  {
    name: 'Uptime',
    text: ({ uptimeSecs }) => timeSpan(uptimeSecs),
    sortBy: ({ uptimeSecs }) => uptimeSecs
  },
  {
    name: 'Behind the primary',
    text: ({ lagSecs }) => timeSpan(lagSecs),
    sortBy: ({ lagSecs }) => lagSecs
  },
  {
    name: 'Priority',
    isNumber: true,
    text: ({ priority }) => (priority === undefined ? undefined : String(priority)),
    sortBy: ({ priority }) => priority
  },
  {
    name: 'Votes',
    isNumber: true,
    text: ({ votes }) => numberText(votes),
    sortBy: ({ votes }) => votes
  },
  { name: 'Copies from', text: ({ syncSource }) => syncSource },
  {
    name: 'Notes',
    text: ({ isSelf, isHidden, delaySecs, problem }) =>
      listText([
        ...(problem ? [problem] : []),
        ...(isSelf ? ['answered'] : []),
        ...(isHidden ? ['hidden'] : []),
        ...(delaySecs === undefined ? [] : [`delayed by ${durationText(delaySecs)}`])
      ])
  }
];

// ── Parts of a sharded cluster ──

const BEING_REMOVED = 'Being removed';
export const shardState = ({ isDraining }: ClusterShard) => (isDraining ? BEING_REMOVED : 'In use');

export const SHARD_COLUMNS: readonly MongoColumn<ShardRow>[] = [
  { name: 'Shard', text: ({ name }) => name },
  {
    name: 'State',
    text: shardState,
    tone: text => (text === BEING_REMOVED ? 'warning' : 'success')
  },
  { name: 'Replica set', text: ({ replicaSet }) => replicaSet },
  { name: 'Members', text: ({ hosts }) => listText(hosts) },
  { name: 'Zones', text: ({ zones }) => listText(zones) }
];

export const shardKeyText = ({ key }: ShardedCollection) =>
  `{ ${key.map(({ field, direction }) => `${field}: ${direction}`).join(', ')} }`;

const NOT_BALANCED = 'not balanced';
export const collectionNotes = ({ isUnique, isTimeSeries, isBalancingOff }: ShardedCollection) =>
  listText([
    ...(isBalancingOff ? [NOT_BALANCED] : []),
    ...(isUnique ? ['unique key'] : []),
    ...(isTimeSeries ? ['time series'] : [])
  ]);

/** A cell has room for the fullest; the details show them all. */
const SHARDS_IN_CELL = 4;

function spreadText(
  shares: readonly ShardShare[],
  shareOf: (share: ShardShare) => number,
  textOf: (share: ShardShare) => string | undefined
): string | undefined {
  const known = shares.filter(share => textOf(share) !== undefined);
  if (known.length === 0) return undefined;
  const shown = [...known].sort((a, b) => shareOf(b) - shareOf(a)).slice(0, SHARDS_IN_CELL);
  const parts = shown.map(
    share => `${share.shard} ${textOf(share)} (${percentText(shareOf(share))})`
  );
  if (known.length > shown.length) parts.push(`${known.length - shown.length} more`);
  return parts.join(', ');
}

export const CHUNKS_COLUMN = 'Chunks';
export const DATA_COLUMN = 'Data';
/** The bar before the numbers. */
const SPREAD_BAR_WIDTH = 88;

export const COLLECTION_COLUMNS: readonly MongoColumn<CollectionRow>[] = [
  { name: 'Collection', text: rowTitle },
  { name: 'Shard key', text: shardKeyText },
  {
    name: CHUNKS_COLUMN,
    extraWidth: SPREAD_BAR_WIDTH,
    text: ({ shares }) =>
      spreadText(
        shares,
        ({ chunkShare }) => chunkShare,
        ({ chunks }) => numberText(chunks)
      ),
    sortBy: ({ chunks }) => chunks?.reduce((sum, { count }) => sum + count, 0)
  },
  {
    name: DATA_COLUMN,
    extraWidth: SPREAD_BAR_WIDTH,
    text: ({ shares, isMeasuring, dataProblem }) =>
      isMeasuring
        ? 'measuring…'
        : (dataProblem ??
          spreadText(
            shares,
            ({ dataShare }) => dataShare,
            ({ dataBytes }) => (dataBytes === undefined ? undefined : formatBytesKB(dataBytes))
          )),
    sortBy: ({ shares }) =>
      shares.some(({ dataBytes }) => dataBytes !== undefined)
        ? shares.reduce((sum, { dataBytes = 0 }) => sum + dataBytes, 0)
        : undefined
  },
  {
    name: 'Notes',
    text: collectionNotes,
    tone: text => (text.startsWith(NOT_BALANCED) ? 'warning' : 'neutral')
  }
];

export const ZONE_COLUMNS: readonly MongoColumn<ZoneRow>[] = [
  { name: 'Zone', text: ({ name }) => name },
  { name: 'Shards', text: ({ shards }) => listText(shards) },
  {
    name: 'Ranges',
    text: ({ ranges }) =>
      listText(ranges.map(({ namespace, count }) => `${namespace}: ${countText(count)}`))
  }
];

export const DATABASES_COLUMNS: readonly MongoColumn<DatabasesRow>[] = [
  { name: 'Primary shard', text: ({ primaryShard }) => primaryShard },
  {
    name: 'Count',
    isNumber: true,
    text: ({ names }) => countText(names.length),
    sortBy: ({ names }) => names.length
  },
  { name: 'Databases', text: ({ names }) => names.join(', ') }
];

const NO_REPORTS = 'No longer reports';
export const routerState = ({ isAlive }: ClusterRouter) => (isAlive ? 'Running' : NO_REPORTS);

export const ROUTER_COLUMNS: readonly MongoColumn<RouterRow>[] = [
  { name: 'Router', text: ({ host }) => host },
  { name: 'State', text: routerState, tone: text => (text === NO_REPORTS ? 'muted' : 'success') },
  { name: 'Version', text: ({ version }) => version },
  {
    name: 'Uptime',
    text: ({ uptimeSecs }) => timeSpan(uptimeSecs),
    sortBy: ({ uptimeSecs }) => uptimeSecs
  },
  {
    name: 'Last report',
    text: ({ lastSeenMs }) => (lastSeenMs === undefined ? undefined : timeText(lastSeenMs)),
    sortBy: ({ lastSeenMs }) => lastSeenMs
  }
];
