// ──────────────────────────────────────────────
// redisTelemetry.ts — Pure parsers for Redis server telemetry replies (R6, #482).
//
// Reads rows in the exact shape `mapRedisReply` produces:
// - `INFO *` and `CLIENT LIST`: one scalar row `{ value: string }`
// - `SLOWLOG GET` and `LATENCY LATEST`: one row per entry `{ '#': string, value: string }`
//   where `value` is the JSON-encoded entry array.
//
// Process-neutral: shared by renderer telemetry provider and integration tests.
// ──────────────────────────────────────────────

import { STATIC_REDIS_COMMAND_FLAGS } from './redisCommandCatalog';
import { parseRedisInfo, type RedisInfoInput } from './redisInfo';
import { redactRedisArgs } from './redisRedactor';
import { formatRedisScalar } from './redisReplyMapper';

// Kept local to `shared/` because process-neutral code may not import `@host/renderer/telemetry`.
// Assignability to `DialectProvider` is checked in `renderer/telemetry.ts`.
export type RedisTelemetryRow = Record<string, unknown>;

export interface RedisConnectionStats {
  connected: number;
  active: number;
}

export interface RedisDatabaseThroughput {
  fetched: number;
  inserted: number;
  updated: number;
  deleted: number;
}

export interface RedisRunningQuery {
  pid: number | string;
  database: string;
  application: string;
  clientIp: string;
  query: string;
  state: string;
  durationMs: number;
}

export interface RedisQueryStat {
  query: string;
  rows: number;
  calls: number;
  min: number;
  mean: number;
  max: number;
}

export interface RedisLogEntry {
  time: string;
  host: string;
  message: string;
}

export interface RedisAiRunningQuery {
  pid: string | number;
  query: string;
  state: string;
  durationMs: number;
}

export interface RedisAiQueryStat {
  query: string;
  calls: number;
  meanMs: number;
  maxMs: number;
  rows: number;
}

export interface RedisStatItem {
  label: string;
  value: string;
}

export type RedisInsightsCardContent =
  | { kind: 'stats'; items: readonly RedisStatItem[] }
  | {
      kind: 'table';
      columns: readonly string[];
      rows: readonly (readonly string[])[];
      emptyMessage?: string;
    };

/** Single source of truth for classifying `INFO commandstats` commands into throughput buckets. */
export const REDIS_THROUGHPUT_GROUPS = {
  deleted: [
    'DEL',
    'UNLINK',
    'HDEL',
    'SREM',
    'ZREM',
    'LREM',
    'LPOP',
    'RPOP',
    'LMPOP',
    'SPOP',
    'ZPOPMIN',
    'ZPOPMAX',
    'XDEL',
    'XTRIM',
    'GETDEL',
    'FLUSHDB',
    'FLUSHALL'
  ],
  deletedPrefixes: ['ZREMRANGEBY'],
  inserted: [
    'SET',
    'SETNX',
    'SETEX',
    'PSETEX',
    'MSET',
    'MSETNX',
    'HSET',
    'HSETNX',
    'HMSET',
    'SADD',
    'ZADD',
    'LPUSH',
    'RPUSH',
    'LPUSHX',
    'RPUSHX',
    'LINSERT',
    'XADD',
    'RESTORE',
    'COPY',
    'APPEND'
  ]
} as const;

const DELETED_COMMANDS: ReadonlySet<string> = new Set(REDIS_THROUGHPUT_GROUPS.deleted);
const INSERTED_COMMANDS: ReadonlySet<string> = new Set(REDIS_THROUGHPUT_GROUPS.inserted);

export interface RedisCommandStatEntry {
  readonly command: string;
  readonly calls: number;
  readonly usec: number;
  readonly usecPerCall: number;
  readonly rejectedCalls: number;
  readonly failedCalls: number;
}

export interface RedisClientListEntry {
  readonly id: string;
  readonly addr: string;
  readonly name: string;
  readonly db: string;
  readonly flags: string;
  readonly idle: number;
  readonly cmd: string;
}

function toFiniteNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function isRedisInfoInput(value: unknown): value is RedisInfoInput {
  if (typeof value === 'string' || value instanceof Uint8Array) return true;
  if (typeof value === 'object' && value !== null && 'format' in value && 'value' in value) {
    const rec = value as Record<string, unknown>;
    return (
      typeof rec.format === 'string' &&
      (typeof rec.value === 'string' || rec.value instanceof Uint8Array)
    );
  }
  return false;
}

/** Extracts the scalar text payload from a single-row `mapRedisReply` result. */
function extractScalarInfo(rows: readonly RedisTelemetryRow[]): string {
  const raw = rows[0]?.value;
  if (raw === null || raw === undefined) return '';
  if (!isRedisInfoInput(raw)) return '';
  const text = formatRedisScalar(raw);
  return text === '(nil)' ? '' : text;
}

function parseInfoRows(rows: readonly RedisTelemetryRow[]): Record<string, string> {
  const raw = rows[0]?.value;
  if (raw === null || raw === undefined || !isRedisInfoInput(raw)) return {};
  if (typeof raw === 'string' && raw === '(nil)') return {};
  return parseRedisInfo(raw);
}

function parseJsonEntry(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isDeletedCommand(command: string): boolean {
  if (DELETED_COMMANDS.has(command)) return true;
  return REDIS_THROUGHPUT_GROUPS.deletedPrefixes.some(prefix => command.startsWith(prefix));
}

type CatalogAccess = 'read' | 'write' | 'other';

function catalogAccess(command: string): CatalogAccess {
  const flags = STATIC_REDIS_COMMAND_FLAGS.get(command)?.flags;
  if (flags?.has('write')) return 'write';
  if (flags?.has('readonly')) return 'read';
  return 'other';
}

/**
 * Parses `INFO clients` rows into `{ connected, active }`.
 * Redis executes commands on a single thread; a client still "active" across a poll interval is
 * one blocked on a command (`blocked_clients`).
 */
export function parseRedisConnectionStats(
  rows: readonly RedisTelemetryRow[]
): RedisConnectionStats {
  const info = parseInfoRows(rows);
  return {
    connected: toFiniteNumber(info.connected_clients),
    active: toFiniteNumber(info.blocked_clients)
  };
}

/** Parses `INFO stats` rows into the cache hit ratio percentage (`100` when both counters are 0). */
export function parseRedisIndexReadRatio(rows: readonly RedisTelemetryRow[]): number {
  const info = parseInfoRows(rows);
  const hits = toFiniteNumber(info.keyspace_hits);
  const misses = toFiniteNumber(info.keyspace_misses);
  const total = hits + misses;
  return total > 0 ? (hits / total) * 100 : 100;
}

/** Parses `cmdstat_<cmd>:calls=...,usec=...` entries from an already-parsed `INFO commandstats` map. */
export function parseRedisCommandStats(info: Record<string, string>): RedisCommandStatEntry[] {
  const entries: RedisCommandStatEntry[] = [];
  for (const [key, value] of Object.entries(info)) {
    if (!key.toLowerCase().startsWith('cmdstat_')) continue;
    const command = key.slice('cmdstat_'.length).toUpperCase();
    if (!command) continue;
    const metrics: Record<string, number> = {};
    for (const part of value.split(',')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      metrics[part.slice(0, eq).trim().toLowerCase()] = toFiniteNumber(part.slice(eq + 1).trim());
    }
    entries.push({
      command,
      calls: metrics.calls ?? 0,
      usec: metrics.usec ?? 0,
      usecPerCall: metrics.usec_per_call ?? 0,
      rejectedCalls: metrics.rejected_calls ?? 0,
      failedCalls: metrics.failed_calls ?? 0
    });
  }
  return entries;
}

/**
 * Aggregates cumulative `INFO commandstats` call counters into throughput buckets. Commands that
 * neither read nor write keys (INFO, PING, CLIENT, the panels' own polls) and commands the static
 * catalog does not know count in no bucket.
 */
export function parseRedisThroughput(rows: readonly RedisTelemetryRow[]): RedisDatabaseThroughput {
  const info = parseInfoRows(rows);
  let fetched = 0;
  let inserted = 0;
  let updated = 0;
  let deleted = 0;

  for (const stat of parseRedisCommandStats(info)) {
    if (isDeletedCommand(stat.command)) {
      deleted += stat.calls;
    } else if (INSERTED_COMMANDS.has(stat.command)) {
      inserted += stat.calls;
    } else {
      const access = catalogAccess(stat.command);
      if (access === 'read') fetched += stat.calls;
      else if (access === 'write') updated += stat.calls;
    }
  }

  return { fetched, inserted, updated, deleted };
}

/** Parses raw `CLIENT LIST` text into structured client entries. */
export function parseRedisClientList(raw: string): RedisClientListEntry[] {
  const entries: RedisClientListEntry[] = [];
  const text = raw.startsWith('txt:') ? raw.slice(4) : raw;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fields: Record<string, string> = {};
    for (const token of trimmed.split(/\s+/)) {
      const eq = token.indexOf('=');
      if (eq <= 0) continue;
      fields[token.slice(0, eq)] = token.slice(eq + 1);
    }
    if (fields.id === undefined) continue;
    entries.push({
      id: fields.id,
      addr: fields.addr ?? '',
      name: fields.name ?? '',
      db: fields.db ?? '',
      flags: fields.flags ?? '',
      idle: toFiniteNumber(fields.idle),
      cmd: fields.cmd ?? ''
    });
  }
  return entries;
}

/** The client that is running `CLIENT LIST` right now is the page's own: not a query to look at or to end. */
function isNotThisPoll(entry: RedisClientListEntry): boolean {
  return entry.idle > 0 || !/^client(\|list)?$/i.test(entry.cmd);
}

/** Parses `CLIENT LIST` rows into `RunningQuery[]`, split by `onlyIdle`. */
export function parseRedisRunningQueries(
  rows: readonly RedisTelemetryRow[],
  onlyIdle: boolean
): RedisRunningQuery[] {
  const entries = parseRedisClientList(extractScalarInfo(rows));
  const queries: RedisRunningQuery[] = entries.filter(isNotThisPoll).map(entry => {
    const isBlocked = entry.flags.includes('b');
    const state = isBlocked ? 'blocked' : entry.idle > 0 ? 'idle' : 'active';
    return {
      pid: entry.id,
      database: entry.db ? `db${entry.db}` : '',
      application: entry.name,
      clientIp: entry.addr,
      query: entry.cmd,
      state,
      durationMs: state === 'idle' ? entry.idle * 1000 : 0
    };
  });
  return onlyIdle
    ? queries.filter(q => q.state === 'idle')
    : queries.filter(q => q.state !== 'idle');
}

/** Validates a Redis client id as a non-negative decimal integer before interpolating into `CLIENT KILL ID`. */
export function validateRedisClientId(pid: number | string): string {
  const text = String(pid).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`Refusing to terminate: '${pid}' is not a valid Redis client id.`);
  }
  return text;
}

/** Parses `SLOWLOG GET 128` rows (each `row.value` a JSON-encoded entry array) with secrets redacted. */
export function parseRedisSlowlog(rows: readonly RedisTelemetryRow[]): RedisQueryStat[] {
  const stats: RedisQueryStat[] = [];
  for (const row of rows) {
    const entry = parseJsonEntry(row.value);
    if (!entry || entry.length < 4) continue;
    const durationMs = toFiniteNumber(entry[2]) / 1000;
    const rawArgs = Array.isArray(entry[3]) ? entry[3].map(formatRedisScalar) : [];
    const query = redactRedisArgs(rawArgs).join(' ');
    stats.push({
      query,
      rows: 0,
      calls: 1,
      min: durationMs,
      mean: durationMs,
      max: durationMs
    });
  }
  return stats;
}

/** Parses `LATENCY LATEST` rows (each `row.value` a JSON-encoded `[event, unixTs, latestMs, maxMs]` array). */
export function parseRedisLatencyLatest(rows: readonly RedisTelemetryRow[]): RedisLogEntry[] {
  const logs: RedisLogEntry[] = [];
  for (const row of rows) {
    const entry = parseJsonEntry(row.value);
    if (!entry || entry.length < 4) continue;
    const eventName = formatRedisScalar(entry[0]);
    const timestampSec = toFiniteNumber(entry[1]);
    const latestMs = toFiniteNumber(entry[2]);
    const maxMs = toFiniteNumber(entry[3]);
    const date = new Date(timestampSec * 1000);
    const time = Number.isFinite(date.getTime()) ? date.toISOString() : '';
    logs.push({
      time,
      host: eventName,
      message: `latest ${latestMs} ms, max ${maxMs} ms`
    });
  }
  return logs;
}

const MEMORY_BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/** Formats a byte count human-readable (`B`, `KB`, `MB`, `GB`; 1 decimal for KB+). */
export function formatRedisBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < MEMORY_BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return unitIdx === 0
    ? `${Math.round(value)} B`
    : `${value.toFixed(1)} ${MEMORY_BYTE_UNITS[unitIdx]}`;
}

function isNestedMemoryValue(key: string, value: unknown): boolean {
  if (key.startsWith('db.')) return true;
  if (value === null || value === undefined) return true;
  if (typeof value === 'object') return true;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) return true;
  }
  return false;
}

function readMemoryStatsMap(rows: readonly RedisTelemetryRow[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const row of rows) {
    if (typeof row.field !== 'string') continue;
    if (isNestedMemoryValue(row.field, row.value)) continue;
    map[row.field] = formatRedisScalar(row.value);
  }
  return map;
}

function parseFiniteOptional(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Parses `MEMORY STATS` rows (in `mapRedisReply`'s `{ field, value }` shape for both RESP2 flat
 * arrays and RESP3 maps) into the Memory Insights card items. Nested `db.*` entries are skipped.
 */
export function parseRedisMemoryStats(
  rows: readonly RedisTelemetryRow[]
): RedisInsightsCardContent {
  const map = readMemoryStatsMap(rows);
  const items: RedisStatItem[] = [];

  const total = parseFiniteOptional(map['total.allocated']);
  if (total !== undefined) items.push({ label: 'Used', value: formatRedisBytesHuman(total) });

  const peak = parseFiniteOptional(map['peak.allocated']);
  if (peak !== undefined) items.push({ label: 'Peak', value: formatRedisBytesHuman(peak) });

  const datasetBytes = parseFiniteOptional(map['dataset.bytes']);
  if (datasetBytes !== undefined) {
    const datasetPct = parseFiniteOptional(map['dataset.percentage']);
    const value =
      datasetPct !== undefined
        ? `${formatRedisBytesHuman(datasetBytes)} (${datasetPct.toFixed(1)}%)`
        : formatRedisBytesHuman(datasetBytes);
    items.push({ label: 'Dataset', value });
  }

  const overhead = parseFiniteOptional(map['overhead.total']);
  if (overhead !== undefined) {
    items.push({ label: 'Overhead', value: formatRedisBytesHuman(overhead) });
  }

  const keys = parseFiniteOptional(map['keys.count']);
  if (keys !== undefined) items.push({ label: 'Keys', value: Math.round(keys).toLocaleString() });

  const bytesPerKey = parseFiniteOptional(map['keys.bytes-per-key']);
  if (bytesPerKey !== undefined) {
    items.push({ label: 'Bytes per key', value: formatRedisBytesHuman(bytesPerKey) });
  }

  const fragmentation = parseFiniteOptional(map.fragmentation);
  if (fragmentation !== undefined) {
    items.push({ label: 'Fragmentation', value: fragmentation.toFixed(2) });
  }

  return { kind: 'stats', items };
}

/**
 * Parses `INFO keyspace` rows into the Keyspace Insights card table, ordered by ascending db index.
 */
export function parseRedisKeyspace(rows: readonly RedisTelemetryRow[]): RedisInsightsCardContent {
  const info = parseInfoRows(rows);
  const dbs: Array<{ index: number; row: string[] }> = [];

  for (const [key, value] of Object.entries(info)) {
    const match = key.match(/^db(\d+)$/);
    if (!match) continue;
    const index = Number.parseInt(match[1], 10);
    if (!Number.isSafeInteger(index) || index < 0) continue;

    const fields: Record<string, string> = {};
    for (const part of value.split(',')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
    const keys = toFiniteNumber(fields.keys);
    const expires = toFiniteNumber(fields.expires);
    const avgTtl = toFiniteNumber(fields.avg_ttl);
    dbs.push({
      index,
      row: [key, keys.toLocaleString(), expires.toLocaleString(), avgTtl > 0 ? `${avgTtl} ms` : '—']
    });
  }

  dbs.sort((a, b) => a.index - b.index);
  return {
    kind: 'table',
    columns: ['Database', 'Keys', 'Expires', 'Avg TTL'],
    rows: dbs.map(d => d.row),
    emptyMessage: 'No keys'
  };
}

/** Parses non-idle `CLIENT LIST` rows for the assistant sidebar context (command name only). */
export function parseRedisAiRunning(rows: readonly RedisTelemetryRow[]): RedisAiRunningQuery[] {
  return parseRedisRunningQueries(rows, false).map(q => ({
    pid: q.pid,
    query: q.query,
    state: q.state,
    durationMs: q.durationMs
  }));
}

/** Parses the top 20 commands by calls from `INFO commandstats` for the assistant sidebar context. */
export function parseRedisAiCommandStats(rows: readonly RedisTelemetryRow[]): RedisAiQueryStat[] {
  const stats = parseRedisCommandStats(parseInfoRows(rows));
  stats.sort((a, b) => b.calls - a.calls);
  return stats.slice(0, 20).map(s => {
    const meanMs = s.usecPerCall / 1000;
    return {
      query: s.command,
      calls: s.calls,
      meanMs,
      maxMs: meanMs,
      rows: 0
    };
  });
}
