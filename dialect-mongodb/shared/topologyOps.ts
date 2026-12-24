// ──────────────────────────────────────────────
// topologyOps.ts: what the Topology tab shows, read from the server's own answers. Nothing here calls a server.
//
// Each part of the picture needs privileges of its own, and Atlas's shared tiers refuse several of the commands. So a part
// is either read or says why not, and the rest stands without it.
// ──────────────────────────────────────────────

import { errorCode } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';
import type { MongoCollectionTarget } from './ops';

/** The most routers, databases, collections and zone ranges that are listed. */
export const TOPOLOGY_LIST_MAX = 100;

export type TopologyPart<T> =
  | { readonly kind: 'read'; readonly value: T }
  | { readonly kind: 'refused'; readonly problem: string };

/** The first entries of a list, and how many there are in all. */
export interface CutList<T> {
  readonly items: readonly T[];
  readonly total: number;
}

// ── Replica set ──

export interface ReplicaMember {
  readonly host: string;
  /** The server's own word: `PRIMARY`, `SECONDARY`, `ARBITER`, `RECOVERING`…; absent when nobody said. */
  readonly state?: string;
  /** False when the member that answered cannot reach it. */
  readonly isReachable: boolean;
  /** What the last attempt to reach it said. */
  readonly problem?: string;
  /** The member that answered. */
  readonly isSelf: boolean;
  readonly uptimeSecs?: number;
  readonly priority?: number;
  readonly votes?: number;
  readonly isHidden: boolean;
  /** How far behind the primary it is kept on purpose. */
  readonly delaySecs?: number;
  readonly syncSource?: string;
  /** Behind the primary; absent for the primary, an arbiter, an unreachable member and a set without a primary. */
  readonly lagSecs?: number;
}

export interface ReplicaElection {
  readonly atMs: number;
  /** The server's own word, as `electionTimeout`. */
  readonly reason?: string;
}

export interface OplogWindow {
  readonly firstMs: number;
  readonly lastMs: number;
  readonly usedBytes?: number;
  readonly maxBytes?: number;
}

export interface ReplicaSetTopology {
  readonly kind: 'replicaSet';
  readonly version: string;
  readonly name: string;
  readonly members: readonly ReplicaMember[];
  readonly hasPrimary: boolean;
  readonly election?: ReplicaElection;
  /** Why the members have no state, health, uptime and lag. */
  readonly statusProblem?: string;
  /** Why they have no priority, votes and delay. */
  readonly configProblem?: string;
  /** Undefined when the oplog holds nothing yet. */
  readonly oplog: TopologyPart<OplogWindow | undefined>;
}

// ── Sharded cluster ──

export interface ClusterRouter {
  readonly host: string;
  readonly version?: string;
  readonly lastSeenMs?: number;
  /** It reported to the cluster within the last minute. */
  readonly isAlive: boolean;
  readonly uptimeSecs?: number;
}

export interface ClusterShard {
  readonly name: string;
  readonly replicaSet?: string;
  readonly hosts: readonly string[];
  readonly zones: readonly string[];
  /** It is being removed, and its data moves to the others. */
  readonly isDraining: boolean;
}

export interface ClusterBalancer {
  readonly isOn: boolean;
  /** Whether it is in a round right now; absent when only its settings could be read. */
  readonly isRunning?: boolean;
  /** The hours of the day it may work in, as `23:00`. */
  readonly window?: { readonly start: string; readonly stop: string };
}

export interface ShardKeyField {
  readonly field: string;
  /** `1`, `-1` or `hashed`. */
  readonly direction: string;
}

export interface ShardCount {
  readonly shard: string;
  readonly count: number;
}

export interface ShardedCollection extends MongoCollectionTarget {
  readonly key: readonly ShardKeyField[];
  readonly isUnique: boolean;
  readonly isTimeSeries: boolean;
  /** The balancer leaves this collection alone. */
  readonly isBalancingOff: boolean;
  /** Absent when the chunks could not be counted. */
  readonly chunks?: readonly ShardCount[];
}

export interface ShardedCollections extends CutList<ShardedCollection> {
  readonly chunksProblem?: string;
}

export interface ClusterZone {
  readonly name: string;
  readonly shards: readonly string[];
  /** How many ranges of the shard key belong to it, by collection. */
  readonly ranges: readonly { readonly namespace: string; readonly count: number }[];
}

export interface ClusterZones {
  readonly zones: readonly ClusterZone[];
  /** More ranges are set than were read. */
  readonly isCut: boolean;
}

export interface ClusterDatabase {
  readonly name: string;
  readonly primaryShard: string;
}

export interface ShardedTopology {
  readonly kind: 'sharded';
  readonly version: string;
  readonly routers: TopologyPart<CutList<ClusterRouter>>;
  readonly shards: TopologyPart<readonly ClusterShard[]>;
  readonly balancer: TopologyPart<ClusterBalancer>;
  readonly collections: TopologyPart<ShardedCollections>;
  readonly zones: TopologyPart<ClusterZones>;
  readonly databases: TopologyPart<CutList<ClusterDatabase>>;
}

export interface StandaloneTopology {
  readonly kind: 'standalone';
  readonly version: string;
  /** As the connection names it: such a server does not say its own. */
  readonly host: string;
}

export type MongoTopology = StandaloneTopology | ReplicaSetTopology | ShardedTopology;

export type MongoTopologyRequest = Readonly<Record<string, never>>;

// ── Data on each shard ──

export interface MongoShardDataRequest {
  readonly collections: readonly MongoCollectionTarget[];
}

export interface ShardData {
  readonly shard: string;
  /** Before compression, with documents that a migration left behind. */
  readonly dataBytes: number;
}

export interface MongoShardDataResult {
  /** One per collection, in the request's order. */
  readonly collections: readonly TopologyPart<readonly ShardData[]>[];
}

// ── Reading values ──

export function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A number, or one of the driver's own number objects. */
export function numberOf(value: unknown): number | undefined {
  if (value === undefined || value === null || value instanceof Date) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** Milliseconds since 1970. A server writes 1970 itself for "never". */
export function timeOf(value: unknown): number | undefined {
  const ms = value instanceof Date ? value.getTime() : NaN;
  return ms > 0 ? ms : undefined;
}

export const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
export const recordsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const textsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(item => textOf(item) ?? []) : [];

// ── What a refusal means ──

const NOT_OFFERED: ReadonlySet<string> = new Set([
  'AtlasError',
  'CommandNotFound',
  'CommandNotSupported',
  'CommandNotSupportedOnView'
]);

/**
 * Why a part is missing. Only the server's name for the error is used: its message can quote a host.
 * `what` was asked for, and `needs` allows it.
 */
export function partProblem(codeName: string | undefined, what: string, needs: string): string {
  if (codeName === 'Unauthorized') return `Your user has no access to ${what}. It needs ${needs}.`;
  if (codeName === 'MaxTimeMSExpired') return `Reading ${what} took too long and was ended.`;
  if (codeName && NOT_OFFERED.has(codeName)) {
    return `This server does not offer ${what}. Atlas's shared tiers refuse it, for example.`;
  }
  return `The server did not give ${what}${codeName ? ` (${codeName})` : ''}.`;
}

const OWN_MESSAGES: ReadonlySet<string> = new Set([
  'MONGO_NOT_CONNECTED',
  'MONGO_STOPPED',
  'MONGO_STOP_UNCONFIRMED'
]);

/** An error of the whole tab without the host names that the driver's messages have: failed calls are logged. */
export function withoutHosts(err: unknown): Error {
  const code = errorCode(err);
  // Without a code, and not the driver's: a bug here, which must stay readable.
  const isHarmless = code
    ? OWN_MESSAGES.has(code)
    : err instanceof Error && !err.name.startsWith('Mongo');
  if (err instanceof Error && isHarmless) return err;
  const failure = new Error(`The server did not answer${code ? ` (${code})` : ''}.`);
  return code ? Object.assign(failure, { code }) : failure;
}

// ── Reading a replica set ──

export interface ReplicaSetAnswers {
  readonly version: string;
  readonly hello: unknown;
  readonly status: TopologyPart<unknown>;
  readonly config: TopologyPart<unknown>;
  /** Undefined when the oplog holds nothing yet. */
  readonly oplog: TopologyPart<OplogWindow | undefined>;
}

const valueOf = (part: TopologyPart<unknown>): Record<string, unknown> =>
  part.kind === 'read' ? recordOf(part.value) : {};

export function readReplicaSet(answers: ReplicaSetAnswers): ReplicaSetTopology {
  const hello = recordOf(answers.hello);
  const status = valueOf(answers.status);
  // The command wraps it: `{ config: { members: […] } }`.
  const config = recordOf(valueOf(answers.config).config);
  const statusByHost = byText(recordsOf(status.members), 'name');
  const configByHost = byText(recordsOf(config.members), 'host');
  const helloStates = statesFromHello(hello);
  const primary = [...statusByHost.values()].find(({ stateStr }) => stateStr === 'PRIMARY');
  const hosts = new Set([...configByHost.keys(), ...statusByHost.keys()]);
  // `hello` leaves hidden members out, so it only stands in for both of the others.
  if (hosts.size === 0) for (const host of helloStates.keys()) hosts.add(host);
  const self = textOf(hello.me);
  const members = [...hosts].map((host): ReplicaMember => {
    const settings = configByHost.get(host);
    const reported = statusByHost.get(host);
    return {
      host,
      ...(settings ? readMemberSettings(settings) : { isHidden: false }),
      ...(reported
        ? readMemberStatus(reported, primary)
        : { isReachable: true, isSelf: host === self, ...stateOf(helloStates.get(host)) })
    };
  });
  const election = primary && readElection(primary, status);
  return {
    kind: 'replicaSet',
    version: answers.version,
    name: textOf(hello.setName) ?? textOf(status.set) ?? '',
    members,
    hasPrimary: members.some(({ state }) => state === 'PRIMARY'),
    ...(election && { election }),
    ...(answers.status.kind === 'refused' && { statusProblem: answers.status.problem }),
    ...(answers.config.kind === 'refused' && { configProblem: answers.config.problem }),
    oplog: answers.oplog
  };
}

function byText(
  records: readonly Record<string, unknown>[],
  name: string
): Map<string, Record<string, unknown>> {
  return new Map(
    records.flatMap((record): [string, Record<string, unknown>][] => {
      const key = textOf(record[name]);
      return key ? [[key, record]] : [];
    })
  );
}

const stateOf = (state: string | undefined) => (state ? { state } : {});

/** What any user may know. It names the primary, the arbiters and itself, and not how the others are. */
function statesFromHello(hello: Record<string, unknown>): Map<string, string | undefined> {
  const states = new Map<string, string | undefined>();
  for (const host of [...textsOf(hello.hosts), ...textsOf(hello.passives)]) {
    states.set(host, undefined);
  }
  for (const host of textsOf(hello.arbiters)) states.set(host, 'ARBITER');
  const self = textOf(hello.me);
  if (self) states.set(self, hello.secondary === true ? 'SECONDARY' : undefined);
  const primary = textOf(hello.primary);
  if (primary) states.set(primary, 'PRIMARY');
  return states;
}

function readMemberSettings(
  settings: Record<string, unknown>
): Pick<ReplicaMember, 'priority' | 'votes' | 'isHidden' | 'delaySecs'> {
  const priority = numberOf(settings.priority);
  const votes = numberOf(settings.votes);
  // `slaveDelay` before 5.0.
  const delaySecs = numberOf(settings.secondaryDelaySecs) ?? numberOf(settings.slaveDelay) ?? 0;
  return {
    isHidden: settings.hidden === true,
    ...(priority !== undefined && { priority }),
    ...(votes !== undefined && { votes }),
    ...(delaySecs > 0 && { delaySecs })
  };
}

function readMemberStatus(
  member: Record<string, unknown>,
  primary: Record<string, unknown> | undefined
): Omit<ReplicaMember, 'host' | 'priority' | 'votes' | 'isHidden' | 'delaySecs'> {
  const state = textOf(member.stateStr);
  const isDown = numberOf(member.health) === 0;
  const problem = textOf(member.lastHeartbeatMessage);
  const isSelf = member.self === true;
  // A member that is down reads `(not reachable/healthy)` as its state.
  if (isDown) return { state: 'DOWN', isReachable: false, isSelf, ...(problem && { problem }) };
  const uptimeSecs = numberOf(member.uptime);
  const syncSource = textOf(member.syncSourceHost);
  const lagSecs = member === primary ? undefined : lagBehind(primary, member);
  return {
    ...stateOf(state),
    isReachable: true,
    isSelf,
    ...(problem && { problem }),
    ...(uptimeSecs !== undefined && { uptimeSecs }),
    ...(syncSource && { syncSource }),
    ...(lagSecs !== undefined && { lagSecs })
  };
}

/** The two times come from different heartbeats, so a member can seem to be ahead by a moment. */
function lagBehind(
  primary: Record<string, unknown> | undefined,
  member: Record<string, unknown>
): number | undefined {
  const [ahead, behind] = [timeOf(primary?.optimeDate), timeOf(member.optimeDate)];
  if (ahead === undefined || behind === undefined) return undefined;
  return Math.max(0, Math.round((ahead - behind) / 1000));
}

function readElection(
  primary: Record<string, unknown>,
  status: Record<string, unknown>
): ReplicaElection | undefined {
  const atMs = timeOf(primary.electionDate);
  if (atMs === undefined) return undefined;
  // A member knows only why it stood for election itself.
  const metrics = primary.self === true ? recordOf(status.electionCandidateMetrics) : {};
  const reason = textOf(metrics.lastElectionReason);
  return { atMs, ...(reason && { reason }) };
}

/** From the first and the last entry, with the collection's sizes where they could be read. */
export function readOplogWindow(
  first: unknown,
  last: unknown,
  stats: unknown
): OplogWindow | undefined {
  const [firstMs, lastMs] = [timeOf(recordOf(first).wall), timeOf(recordOf(last).wall)];
  if (firstMs === undefined || lastMs === undefined) return undefined;
  const { size, maxSize } = recordOf(recordOf(stats).storageStats);
  const [usedBytes, maxBytes] = [numberOf(size), numberOf(maxSize)];
  return {
    firstMs,
    lastMs,
    ...(usedBytes !== undefined && { usedBytes }),
    ...(maxBytes !== undefined && { maxBytes })
  };
}

// ── Reading a sharded cluster ──

/** A router reports every 10 seconds, and its entry stays when it is gone. */
const ROUTER_SILENT_MS = 60_000;

export function readRouter(document: unknown, nowMs: number): ClusterRouter {
  const { _id, mongoVersion, ping, up } = recordOf(document);
  const version = textOf(mongoVersion);
  const lastSeenMs = timeOf(ping);
  const isAlive = lastSeenMs !== undefined && nowMs - lastSeenMs < ROUTER_SILENT_MS;
  const uptimeSecs = isAlive ? numberOf(up) : undefined;
  return {
    host: textOf(_id) ?? '',
    isAlive,
    ...(version && { version }),
    ...(lastSeenMs !== undefined && { lastSeenMs }),
    ...(uptimeSecs !== undefined && { uptimeSecs })
  };
}

/** From `listShards`, or from `config.shards`, which has the same entries. */
export function readShard(document: unknown): ClusterShard {
  const { _id, host, tags, draining } = recordOf(document);
  // `s1/one:27018,two:27018`
  const address = textOf(host) ?? '';
  const slash = address.indexOf('/');
  const hosts = address.slice(slash + 1).split(',');
  return {
    name: textOf(_id) ?? '',
    ...(slash > 0 && { replicaSet: address.slice(0, slash) }),
    hosts: hosts.filter(Boolean),
    zones: textsOf(tags),
    isDraining: draining === true
  };
}

/** `status` is the answer of `balancerStatus`, if it gave one; `settings` the balancer's entry in `config.settings`. */
export function readBalancer(status: unknown, settings: unknown): ClusterBalancer {
  const saved = recordOf(settings);
  const mode = textOf(recordOf(status).mode) ?? textOf(saved.mode);
  const running = recordOf(status).inBalancerRound;
  const { start, stop } = recordOf(saved.activeWindow);
  const [from, to] = [textOf(start), textOf(stop)];
  return {
    // `autoSplitOnly` splits chunks and moves none.
    isOn: mode ? mode === 'full' : saved.stopped !== true,
    ...(typeof running === 'boolean' && { isRunning: running }),
    ...(from && to && { window: { start: from, stop: to } })
  };
}

/** Time series are stored, and sharded, under this name. */
const BUCKETS_PREFIX = 'system.buckets.';

/** `key` is a list of `{ k, v }`: in an object, a field called `0` would lose its place. */
export function readShardedCollection(document: unknown): ShardedCollection {
  const { _id, key, unique, noBalance, timeseriesFields } = recordOf(document);
  const namespace = textOf(_id) ?? '';
  const dot = namespace.indexOf('.');
  const stored = namespace.slice(dot + 1);
  const isBucket = stored.startsWith(BUCKETS_PREFIX);
  return {
    database: namespace.slice(0, dot),
    collection: isBucket ? stored.slice(BUCKETS_PREFIX.length) : stored,
    key: recordsOf(key).map(({ k, v }) => ({ field: String(k), direction: String(v) })),
    isUnique: unique === true,
    isTimeSeries: isBucket || isRecord(timeseriesFields),
    isBalancingOff: noBalance === true
  };
}

export interface ChunkCount extends ShardCount {
  /** The collection's place in the list. */
  readonly index: number;
}

export function withChunks(
  collections: readonly ShardedCollection[],
  counts: readonly ChunkCount[]
): ShardedCollection[] {
  const chunks = collections.map((): ShardCount[] => []);
  for (const { index, shard, count } of counts) chunks[index]?.push({ shard, count });
  return collections.map((collection, index) => ({ ...collection, chunks: chunks[index] }));
}

/** `groups` counts the ranges in `config.tags` by collection and zone; a zone without any is known from its shards. */
export function readZones(
  groups: readonly unknown[],
  shards: readonly ClusterShard[],
  limit = TOPOLOGY_LIST_MAX
): ClusterZones {
  const zones = new Map<string, { shards: string[]; ranges: ClusterZone['ranges'][number][] }>();
  const zoneOf = (name: string) => {
    const known = zones.get(name) ?? { shards: [], ranges: [] };
    zones.set(name, known);
    return known;
  };
  for (const shard of shards) for (const zone of shard.zones) zoneOf(zone).shards.push(shard.name);
  for (const group of groups.slice(0, limit)) {
    const { _id, count } = recordOf(group);
    const { ns, tag } = recordOf(_id);
    zoneOf(String(tag)).ranges.push({ namespace: String(ns), count: numberOf(count) ?? 0 });
  }
  const names = [...zones.keys()].sort();
  return {
    zones: names.map(name => ({ name, ...zoneOf(name) })),
    isCut: groups.length > limit
  };
}

export function readClusterDatabase(document: unknown): ClusterDatabase {
  const { _id, primary } = recordOf(document);
  return { name: textOf(_id) ?? '', primaryShard: textOf(primary) ?? '' };
}

/** One answer of `$collStats` for each shard that has a part of the collection. */
export function readShardData(stats: readonly unknown[]): ShardData[] {
  return stats.flatMap(answer => {
    const { shard, storageStats } = recordOf(answer);
    const name = textOf(shard);
    return name ? [{ shard: name, dataBytes: numberOf(recordOf(storageStats).size) ?? 0 }] : [];
  });
}

// ── What the tab draws ──

export interface ShardShare {
  readonly shard: string;
  readonly chunks?: number;
  readonly dataBytes?: number;
  /** From 0 to 1, of all the chunks or all the data. */
  readonly chunkShare: number;
  readonly dataShare: number;
}

/** How a collection is spread. A shard of the cluster that has nothing of it is there too, with 0. */
export function shardShares(
  shardNames: readonly string[],
  chunks: readonly ShardCount[] | undefined,
  data: readonly ShardData[] | undefined
): ShardShare[] {
  const chunksOf = new Map(chunks?.map(({ shard, count }) => [shard, count]));
  const bytesOf = new Map(data?.map(({ shard, dataBytes }) => [shard, dataBytes]));
  const names = [...new Set([...shardNames, ...chunksOf.keys(), ...bytesOf.keys()])].sort();
  const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);
  // An empty collection has shares of 0.
  const allChunks = sum(chunksOf.values()) || 1;
  const allBytes = sum(bytesOf.values()) || 1;
  return names.map(shard => {
    const [count, bytes] = [chunksOf.get(shard) ?? 0, bytesOf.get(shard) ?? 0];
    return {
      shard,
      ...(chunks && { chunks: count }),
      ...(data && { dataBytes: bytes }),
      chunkShare: count / allChunks,
      dataShare: bytes / allBytes
    };
  });
}

const DURATION_UNITS = [
  ['d', 86_400],
  ['h', 3_600],
  ['min', 60],
  ['s', 1]
] as const;

/** `3 d 4 h`, `12 min 5 s`, `0 s`: the largest unit and the one below it. */
export function durationText(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const first = DURATION_UNITS.findIndex(([, size]) => whole >= size);
  if (first < 0) return '0 s';
  let rest = whole;
  const parts = DURATION_UNITS.slice(first, first + 2).map(([unit, size]) => {
    const count = Math.floor(rest / size);
    rest %= size;
    return { unit, count };
  });
  return parts.flatMap(({ unit, count }) => (count > 0 ? [`${count} ${unit}`] : [])).join(' ');
}
