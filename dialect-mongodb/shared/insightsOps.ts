// ──────────────────────────────────────────────
// insightsOps.ts: what the Insights and the Logs & Queries tabs ask for, and what they show of the server's state, sizes,
// index use and log. Nothing here calls a server. Operations are read in `serverOperations.ts`.
//
// Each part needs a privilege of its own, so a part is either read or says why not (`TopologyPart`).
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { redactMongoQuery, redactMongoUris } from './mongoRedactor';
import { shellKey } from './mongoShellText';
import {
  isBackground,
  redactObjectText,
  type ServerOperation,
  type SlowOperation
} from './serverOperations';
import {
  numberOf,
  recordOf,
  recordsOf,
  textOf,
  timeOf,
  type CutList,
  type TopologyPart
} from './topologyOps';

/** The most collections that are measured one by one. */
export const INSIGHTS_COLLECTIONS_MAX = 200;
export const OPERATIONS_MAX = 200;
export const SLOW_OPERATIONS_MAX = 100;
/** The server keeps its last 1,024 lines. */
export const LOG_LINES_MAX = 300;
export const LOG_DETAILS_MAX = 4_000;
export const MAX_SLOW_MS = 3_600_000;

export const CLUSTER_MONITOR = 'the role "clusterMonitor"';

// ── Requests and results ──

export type MongoServerStatusRequest = Readonly<Record<string, never>>;

export interface MongoDatabaseRequest {
  readonly database: string;
}

export interface MongoOperationsResult {
  readonly isRouter: boolean;
  readonly operations: TopologyPart<CutList<ServerOperation>>;
  /** Why only this user's own operations are listed. */
  readonly ownOnlyReason?: string;
  /** Why nothing can be stopped here. */
  readonly stopRefusal?: string;
}

export interface MongoKillOpRequest {
  /** As listed: `4711`, or `shard1:4711` from a router. */
  readonly opId: string;
}

export interface MongoKillOpResult {
  /** `ended`: it was over before it could be stopped. */
  readonly outcome: 'sent' | 'ended';
}

export const SLOW_OPERATION_ORDERS = ['slowest', 'latest'] as const;
export type SlowOperationOrder = (typeof SLOW_OPERATION_ORDERS)[number];

export interface MongoSlowOperationsRequest extends MongoDatabaseRequest {
  readonly order: SlowOperationOrder;
}

export interface ProfilerStatus {
  /** 0: off, 1: slow operations, 2: all of them. */
  readonly level: number;
  readonly slowMs: number;
  /** The share of the slow operations it records, from 0 to 1. */
  readonly sampleRate: number;
  /** It records by a filter that someone set, not by time. */
  readonly hasFilter: boolean;
}

export type MongoSlowOperationsResult =
  | { readonly kind: 'router' }
  | {
      readonly kind: 'read';
      readonly status: TopologyPart<ProfilerStatus>;
      readonly operations: TopologyPart<CutList<SlowOperation>>;
      /** The replica set member that answered; each has a profiler of its own. */
      readonly member?: string;
      readonly changeRefusal?: string;
    };

export interface MongoSetProfilingRequest extends MongoDatabaseRequest {
  /** Absent: turn it off. */
  readonly slowMs?: number;
}

export interface MongoSetProfilingResult {
  /** The threshold as it is now, for every database of the server and for its log. */
  readonly slowMs: number;
  /** Turning it off has put back the threshold from before Darang changed it. */
  readonly isPutBack: boolean;
}

export const SERVER_LOGS = ['global', 'startupWarnings'] as const;
export type ServerLogName = (typeof SERVER_LOGS)[number];

export interface MongoServerLogRequest {
  readonly log: ServerLogName;
  readonly onlyProblems: boolean;
}

export type LogSeverity = 'fatal' | 'error' | 'warning' | 'info' | 'debug';

export interface ServerLogLine {
  readonly atMs?: number;
  readonly severity: LogSeverity;
  /** The server's own word, as `NETWORK`. */
  readonly component?: string;
  readonly message: string;
  /** What the line says beyond its message, as shell text without credentials. */
  readonly details?: string;
}

export interface MongoServerLogResult {
  readonly isRouter: boolean;
  readonly member?: string;
  /** The newest first. */
  readonly lines: TopologyPart<CutList<ServerLogLine>>;
}

// ── Running operations ──

/** The longest first. The server's own work comes last, or it would fill the list: it runs since the start. */
export function listOperations(operations: readonly ServerOperation[]): CutList<ServerOperation> {
  const items = [...operations].sort(
    (a, b) =>
      Number(isBackground(a)) - Number(isBackground(b)) || (b.durationMs ?? 0) - (a.durationMs ?? 0)
  );
  return { items: items.slice(0, OPERATIONS_MAX), total: items.length };
}

// ── The state of a server ──

const OPERATION_COUNTERS = ['query', 'getmore', 'insert', 'update', 'delete', 'command'] as const;
export type OperationCounter = (typeof OPERATION_COUNTERS)[number];

export interface TicketUse {
  readonly used: number;
  readonly total: number;
}

/** One answer of `serverStatus`. Its counters go up from the start of the server. */
export interface ServerSample {
  readonly host: string;
  readonly pid: number;
  readonly isRouter: boolean;
  readonly atMs: number;
  readonly uptimeMs: number;
  readonly connections: {
    readonly current: number;
    readonly available: number;
    readonly active?: number;
    readonly refused?: number;
  };
  readonly operations: Readonly<Record<OperationCounter, number>>;
  readonly network: {
    readonly bytesIn: number;
    readonly bytesOut: number;
    readonly requests: number;
  };
  readonly residentBytes?: number;
  /** Absent on a router, which stores nothing. */
  readonly cache?: {
    readonly maxBytes: number;
    readonly usedBytes: number;
    readonly dirtyBytes: number;
    readonly pagesRead: number;
    readonly pagesRequested: number;
  };
  /** Absent on a router, which takes no locks on data. */
  readonly queues?: {
    readonly readers: number;
    readonly writers: number;
    readonly readTickets?: TicketUse;
    readonly writeTickets?: TicketUse;
  };
  readonly asserts: { readonly user: number; readonly warning: number; readonly server: number };
}

const MB = 1024 * 1024;
const countOf = (value: unknown) => numberOf(value) ?? 0;

export function readServerSample(status: unknown): ServerSample {
  const { host, pid, process, uptimeMillis, localTime, connections, ...rest } = recordOf(status);
  const { current, available, active, rejected } = recordOf(connections);
  const [counters, network, asserts] = [rest.opcounters, rest.network, rest.asserts].map(recordOf);
  const resident = numberOf(recordOf(rest.mem).resident);
  const isRouter = process === 'mongos';
  const cache = readCache(recordOf(rest.wiredTiger).cache);
  return {
    host: textOf(host) ?? '',
    pid: countOf(pid),
    isRouter,
    atMs: timeOf(localTime) ?? 0,
    uptimeMs: countOf(uptimeMillis),
    connections: {
      current: countOf(current),
      available: countOf(available),
      ...optionalCount('active', active),
      ...optionalCount('refused', rejected)
    },
    operations: Object.fromEntries(
      OPERATION_COUNTERS.map(name => [name, countOf(counters[name])])
    ) as Record<OperationCounter, number>,
    network: {
      bytesIn: countOf(network.bytesIn),
      bytesOut: countOf(network.bytesOut),
      requests: countOf(network.numRequests)
    },
    ...(resident !== undefined && { residentBytes: resident * MB }),
    ...(cache && { cache }),
    ...(!isRouter && { queues: readQueues(rest) }),
    asserts: {
      user: countOf(asserts.user),
      warning: countOf(asserts.warning),
      server: countOf(asserts.regular) + countOf(asserts.msg) + countOf(asserts.tripwire)
    }
  };
}

function optionalCount<K extends string>(name: K, value: unknown): { [P in K]?: number } {
  const count = numberOf(value);
  return count === undefined ? {} : ({ [name]: count } as { [P in K]?: number });
}

function readCache(value: unknown): ServerSample['cache'] {
  if (!isRecord(value)) return undefined;
  return {
    maxBytes: countOf(value['maximum bytes configured']),
    usedBytes: countOf(value['bytes currently in the cache']),
    dirtyBytes: countOf(value['tracked dirty bytes in the cache']),
    pagesRead: countOf(value['pages read into cache']),
    pagesRequested: countOf(value['pages requested from the cache'])
  };
}

function readQueues(status: Record<string, unknown>): ServerSample['queues'] {
  const { readers, writers } = recordOf(recordOf(status.globalLock).currentQueue);
  // 8.0 moved the tickets from `wiredTiger` to `queues`.
  const tickets = isRecord(recordOf(status.queues).execution)
    ? recordOf(recordOf(status.queues).execution)
    : recordOf(recordOf(status.wiredTiger).concurrentTransactions);
  const [readTickets, writeTickets] = [readTicketUse(tickets.read), readTicketUse(tickets.write)];
  return {
    readers: countOf(readers),
    writers: countOf(writers),
    ...(readTickets && { readTickets }),
    ...(writeTickets && { writeTickets })
  };
}

function readTicketUse(value: unknown): TicketUse | undefined {
  const { out, totalTickets } = recordOf(value);
  const [used, total] = [numberOf(out), numberOf(totalTickets)];
  return used === undefined || total === undefined ? undefined : { used, total };
}

// ── Rates ──

export interface ServerRates {
  /** Each per second. */
  readonly operations: Readonly<Record<OperationCounter, number>>;
  readonly bytesIn: number;
  readonly bytesOut: number;
  readonly requests: number;
  /** Counted since the sample before. */
  readonly newAsserts: ServerSample['asserts'];
  /** The share of the pages that were not in the cache, from 0 to 1; absent when none was asked for. */
  readonly cacheMissShare?: number;
}

/**
 * What happened between two samples; undefined when they do not belong together. A connection to several routers is
 * answered by any of them, and a restart sets the counters back.
 */
export function ratesBetween(before: ServerSample, now: ServerSample): ServerRates | undefined {
  if (before.host !== now.host || before.pid !== now.pid) return undefined;
  const seconds = (now.uptimeMs - before.uptimeMs) / 1000;
  if (seconds <= 0) return undefined;
  // The counters of assertions start again at 0 when they get too large.
  const grown = (from: number, to: number) => Math.max(0, to - from);
  const perSecond = (from: number, to: number) => grown(from, to) / seconds;
  const requested = grown(before.cache?.pagesRequested ?? 0, now.cache?.pagesRequested ?? 0);
  const read = grown(before.cache?.pagesRead ?? 0, now.cache?.pagesRead ?? 0);
  return {
    operations: Object.fromEntries(
      OPERATION_COUNTERS.map(name => [
        name,
        perSecond(before.operations[name], now.operations[name])
      ])
    ) as Record<OperationCounter, number>,
    bytesIn: perSecond(before.network.bytesIn, now.network.bytesIn),
    bytesOut: perSecond(before.network.bytesOut, now.network.bytesOut),
    requests: perSecond(before.network.requests, now.network.requests),
    newAsserts: {
      user: grown(before.asserts.user, now.asserts.user),
      warning: grown(before.asserts.warning, now.asserts.warning),
      server: grown(before.asserts.server, now.asserts.server)
    },
    ...(before.cache &&
      now.cache &&
      requested > 0 && { cacheMissShare: Math.min(1, read / requested) })
  };
}

export const HISTORY_MAX = 60;

export interface ServerPoint {
  readonly atMs: number;
  readonly rates: ServerRates;
}

/** The samples of the last minutes as rates. */
export interface ServerHistory {
  /** The last sample of each server that answered. */
  readonly latest: readonly ServerSample[];
  readonly points: readonly ServerPoint[];
  /** Why the last sample could not be taken. */
  readonly problem?: string;
}

export function addSample(
  history: ServerHistory | undefined,
  answer: TopologyPart<ServerSample>
): ServerHistory {
  const { latest = [], points = [] } = history ?? {};
  if (answer.kind === 'refused') return { latest, points, problem: answer.problem };
  const sample = answer.value;
  const before = latest.find(({ host }) => host === sample.host);
  const rates = before && ratesBetween(before, sample);
  return {
    latest: [sample, ...latest.filter(other => other !== before)],
    points: rates ? [...points, { atMs: sample.atMs, rates }].slice(-HISTORY_MAX) : points
  };
}

// ── Sizes and index use ──

export interface DatabaseTotals {
  readonly collections: number;
  readonly views: number;
  readonly documents: number;
  readonly dataBytes: number;
  readonly storageBytes: number;
  readonly indexes: number;
  readonly indexBytes: number;
}

export interface CollectionSize {
  readonly collection: string;
  /** Undefined for a time series: the server counts only its buckets. */
  readonly documents?: number;
  /** Before compression. */
  readonly dataBytes: number;
  readonly storageBytes: number;
  readonly indexBytes: number;
  readonly indexSizes: Readonly<Record<string, number>>;
}

export interface IndexUse {
  readonly collection: string;
  readonly name: string;
  /** As shell text. */
  readonly key: string;
  readonly operations: number;
  /** From when on every server that answered has counted. */
  readonly sinceMs?: number;
  /** Which servers counted. */
  readonly hosts: readonly string[];
  readonly isUnique: boolean;
  readonly isTtl: boolean;
  readonly isBuilding: boolean;
}

export interface MongoDatabaseInsights {
  readonly kind: 'standalone' | 'replicaSet' | 'sharded';
  readonly totals: TopologyPart<DatabaseTotals>;
  /** Only the first ones by name are measured. */
  readonly collections: TopologyPart<CutList<CollectionSize>>;
  readonly indexes: TopologyPart<readonly IndexUse[]>;
}

export function readDatabaseTotals(stats: unknown): DatabaseTotals {
  const values = recordOf(stats);
  return {
    collections: countOf(values.collections),
    views: countOf(values.views),
    documents: countOf(values.objects),
    dataBytes: countOf(values.dataSize),
    storageBytes: countOf(values.storageSize),
    indexes: countOf(values.indexes),
    indexBytes: countOf(values.indexSize)
  };
}

/** `answers` of `$collStats`: one for each shard that has a part of the collection. */
export function readCollectionSize(
  collection: string,
  answers: readonly unknown[]
): CollectionSize {
  const stats = answers.map(answer => recordOf(recordOf(answer).storageStats));
  const sum = (name: string) => stats.reduce((total, shard) => total + countOf(shard[name]), 0);
  const indexSizes = new Map<string, number>();
  for (const shard of stats) {
    for (const [name, size] of Object.entries(recordOf(shard.indexSizes))) {
      indexSizes.set(name, (indexSizes.get(name) ?? 0) + countOf(size));
    }
  }
  return {
    collection,
    ...(stats.some(shard => shard.count !== undefined) && { documents: sum('count') }),
    dataBytes: sum('size'),
    storageBytes: sum('storageSize'),
    indexBytes: sum('totalIndexSize'),
    indexSizes: Object.fromEntries(indexSizes)
  };
}

/** `answers` of `$indexStats`, one for each index and shard, with `key` as a list of `{ k, v }`. */
export function readIndexUses(collection: string, answers: readonly unknown[]): IndexUse[] {
  const uses = new Map<string, IndexUse>();
  for (const answer of answers.filter(isRecord)) {
    const name = textOf(answer.name) ?? '';
    const known = uses.get(name);
    const { ops, since } = recordOf(answer.accesses);
    const spec = recordOf(answer.spec);
    const times = [known?.sinceMs, timeOf(since)].filter(time => time !== undefined);
    const host = textOf(answer.host);
    uses.set(name, {
      collection,
      name,
      key: known?.key ?? indexKeyText(answer.key),
      operations: (known?.operations ?? 0) + countOf(ops),
      ...(times.length > 0 && { sinceMs: Math.max(...times) }),
      hosts: [...(known?.hosts ?? []), ...(host ? [host] : [])],
      isUnique: known?.isUnique === true || spec.unique === true,
      isTtl: known?.isTtl === true || spec.expireAfterSeconds !== undefined,
      isBuilding: known?.isBuilding === true || answer.building === true
    });
  }
  return [...uses.values()];
}

function indexKeyText(key: unknown): string {
  const fields = recordsOf(key).map(({ k, v }) => {
    const direction = typeof v === 'string' ? JSON.stringify(v) : String(v);
    return `${shellKey(String(k))}: ${direction}`;
  });
  return `{ ${fields.join(', ')} }`;
}

/** No operation chose it. The index on `_id` is left out: every collection has to have it. */
export const isUnusedIndex = ({ name, operations, isBuilding }: IndexUse) =>
  operations === 0 && !isBuilding && name !== '_id_';

// ── The profiler ──

export function readProfilerStatus(answer: unknown): ProfilerStatus {
  const { was, slowms, sampleRate, filter } = recordOf(answer);
  return {
    level: countOf(was),
    slowMs: countOf(slowms),
    sampleRate: numberOf(sampleRate) ?? 1,
    hasFilter: isRecord(filter)
  };
}

// ── The log ──

const SEVERITIES: Readonly<Record<string, LogSeverity>> = {
  F: 'fatal',
  E: 'error',
  W: 'warning',
  I: 'info'
};
const PROBLEMS: ReadonlySet<LogSeverity> = new Set(['fatal', 'error', 'warning']);

/** Up to 4.2: `2020-05-20T19:17:06.188+0000 I  ACCESS   [conn1] Successfully authenticated`. */
const OLD_LINE_RE = /^(\S+)\s+([FEWID]\d?)\s+(\S+)\s+\[[^\]]*\]\s+([\s\S]*)$/;

const clip = (text: string) =>
  text.length > LOG_DETAILS_MAX ? `${text.slice(0, LOG_DETAILS_MAX)}…` : text;

/** Without one of these a text holds no call, no command and no quoted value. */
const QUOTES_RE = /["'`\\([{:=]/;

/** Such a text can be prose with the name of a call in it: "Auth metrics report". */
const redactMessage = (text: string) =>
  QUOTES_RE.test(text) ? redactMongoQuery(text) : redactMongoUris(text);

/** Lines quote commands, so what they say goes through the redactor for credentials before it is cut. */
export function readLogLine(line: string): ServerLogLine {
  const entry = parsedEntry(line);
  if (!entry) return readOldLine(line);
  const { t, s, c, msg, attr } = entry;
  const component = textOf(c);
  const details = isRecord(attr) && Object.keys(attr).length > 0 ? detailsText(attr) : undefined;
  return {
    ...lineTime(textOf(recordOf(t).$date)),
    severity: SEVERITIES[textOf(s) ?? ''] ?? 'debug',
    ...(component && component !== '-' && { component }),
    message: clip(redactMessage(textOf(msg) ?? '')),
    ...(details && { details })
  };
}

function parsedEntry(line: string): Record<string, unknown> | undefined {
  try {
    const entry: unknown = JSON.parse(line);
    return isRecord(entry) ? entry : undefined;
  } catch {
    // Written by an older server, or cut off.
    return undefined;
  }
}

function readOldLine(line: string): ServerLogLine {
  const match = OLD_LINE_RE.exec(line.trim());
  if (!match) return { severity: 'info', message: clip(redactMessage(line.trim())) };
  const [, time, severity, component, message] = match;
  return {
    ...lineTime(time),
    severity: SEVERITIES[severity[0]] ?? 'debug',
    ...(component !== '-' && { component }),
    message: clip(redactMessage(message))
  };
}

function lineTime(text: string | undefined): { atMs?: number } {
  const atMs = text ? Date.parse(text) : NaN;
  return Number.isNaN(atMs) ? {} : { atMs };
}

/** A value can itself be a command as text, which only shows once it is read on its own. */
function detailsText(attributes: Record<string, unknown>): string {
  const text = JSON.stringify(attributes, (_name, value: unknown) =>
    typeof value === 'string' ? redactMongoQuery(value) : value
  );
  return clip(redactObjectText(text));
}

/** From the server's lines, the oldest first. `total` counts those that match. */
export function readServerLog(
  lines: readonly string[],
  { onlyProblems }: Pick<MongoServerLogRequest, 'onlyProblems'>
): CutList<ServerLogLine> {
  const read = lines
    .map(readLogLine)
    .filter(({ severity }) => !onlyProblems || PROBLEMS.has(severity));
  return { items: read.slice(-LOG_LINES_MAX).reverse(), total: read.length };
}
