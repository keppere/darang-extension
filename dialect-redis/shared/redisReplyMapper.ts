// ──────────────────────────────────────────────
// redisReplyMapper.ts — Maps RESP2/RESP3 replies to Darang QueryResult grids.
//
// Process-neutral: operates on Uint8Array (which Node Buffer extends), Map, Set, arrays and
// scalars. Numbers and doubles are always formatted as text so 64-bit integers and inf/nan
// never lose precision or fail JSON serialization.
// ──────────────────────────────────────────────

import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import { ftAggregateRows, ftSearchRows, type FtRows } from './redisFtMapper';

/** Default maximum number of rows kept for one console command reply. */
export const REDIS_CONSOLE_MAX_ROWS = 10_000;

export interface MapRedisReplyOptions {
  readonly respVersion: 2 | 3;
  readonly sql: string;
  readonly executionTimeMs: number;
  readonly maxRows?: number;
  readonly sessionDatabase?: string;
  readonly messages?: readonly string[];
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

const SINGLE_PAIR_COMMANDS = new Set(['HGETALL', 'HELLO']);

const SUBCOMMAND_PAIR_COMMANDS = new Set([
  'CONFIG|GET',
  'ACL|GETUSER',
  'MEMORY|STATS',
  'XINFO|STREAM',
  'FUNCTION|STATS',
  'COMMAND|DOCS',
  'LATENCY|HISTOGRAM',
  'CLUSTER|LINKS'
]);

const ALWAYS_WITHSCORES_COMMANDS = new Set(['ZPOPMIN', 'ZPOPMAX']);

const OPTIONAL_WITHSCORES_COMMANDS = new Set([
  'ZRANGE',
  'ZREVRANGE',
  'ZRANGEBYSCORE',
  'ZREVRANGEBYSCORE',
  'ZRANDMEMBER',
  'ZDIFF',
  'ZINTER',
  'ZUNION'
]);

/** True when a value looks like a node-redis `VerbatimString` (`{ format: string, value: string | Uint8Array }`). */
function isVerbatimString(value: unknown): value is { format: string; value: string | Uint8Array } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array) &&
    !(value instanceof Map) &&
    !(value instanceof Set) &&
    'format' in value &&
    'value' in value &&
    typeof (value as Record<string, unknown>).format === 'string' &&
    (typeof (value as Record<string, unknown>).value === 'string' ||
      (value as Record<string, unknown>).value instanceof Uint8Array) &&
    Object.keys(value).length === 2
  );
}

/** Formats raw bytes as UTF-8 when valid (and NUL-free), otherwise redis-cli `\xHH` escapes. */
export function formatRedisBytes(bytes: Uint8Array): string {
  let hasNul = false;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      hasNul = true;
      break;
    }
  }
  if (!hasNul) {
    try {
      return utf8Fatal.decode(bytes);
    } catch {
      // Fall through to binary escaping.
    }
  }
  const bs = String.fromCharCode(0x5c);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e && b !== 0x5c) {
      out += String.fromCharCode(b);
    } else if (b === 0x5c) {
      out += bs + bs;
    } else if (b === 0x0a) {
      out += `${bs}n`;
    } else if (b === 0x0d) {
      out += `${bs}r`;
    } else if (b === 0x09) {
      out += `${bs}t`;
    } else {
      out += `${bs}x${b.toString(16).padStart(2, '0')}`;
    }
  }
  return out;
}

/** Formats a scalar reply value as text (never through lossy JS number coercion). */
export function formatRedisScalar(value: unknown): string {
  if (value === null || value === undefined) return '(nil)';
  if (value instanceof Uint8Array) return formatRedisBytes(value);
  if (isVerbatimString(value)) {
    return value.value instanceof Uint8Array ? formatRedisBytes(value.value) : value.value;
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'nan';
    if (value === Infinity) return 'inf';
    if (value === -Infinity) return '-inf';
    return String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Error) return value.message || String(value);
  return JSON.stringify(toJsonSafe(value));
}

function isNestedCollection(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value) || value instanceof Map || value instanceof Set) return true;
  if (typeof value === 'object' && !(value instanceof Uint8Array) && !(value instanceof Error)) {
    return !isVerbatimString(value);
  }
  return false;
}

/** Recursively converts nested RESP replies into JSON-serializable values. */
function toJsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return formatRedisBytes(value);
  if (isVerbatimString(value)) {
    return value.value instanceof Uint8Array ? formatRedisBytes(value.value) : value.value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'nan';
    if (value === Infinity) return 'inf';
    if (value === -Infinity) return '-inf';
    return String(value);
  }
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (value instanceof Error) return value.message || String(value);
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value instanceof Set) return Array.from(value, toJsonSafe);
  if (value instanceof Map) {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of value.entries()) {
      obj[formatRedisScalar(k)] = toJsonSafe(v);
    }
    return obj;
  }
  if (typeof value === 'object') {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      obj[k] = toJsonSafe(v);
    }
    return obj;
  }
  return String(value);
}

export function formatRedisCell(value: unknown): string {
  if (isNestedCollection(value)) {
    return JSON.stringify(toJsonSafe(value));
  }
  return formatRedisScalar(value);
}

/** True when the command produces `(member, score)` pairs under either RESP2 or RESP3. */
export function isWithScoresCommand(args: readonly string[]): boolean {
  const cmd = args[0]?.toUpperCase();
  if (!cmd) return false;
  if (ALWAYS_WITHSCORES_COMMANDS.has(cmd)) return true;
  if (!OPTIONAL_WITHSCORES_COMMANDS.has(cmd)) return false;
  for (let i = 1; i < args.length; i++) {
    if (args[i]?.toUpperCase() === 'WITHSCORES') return true;
  }
  return false;
}

/** True when the command returns a flat key/value pair array under RESP2. */
export function isResp2PairCommand(args: readonly string[]): boolean {
  const cmd = args[0]?.toUpperCase();
  if (!cmd) return false;
  if (SINGLE_PAIR_COMMANDS.has(cmd)) return true;
  const sub = args[1]?.toUpperCase();
  return sub !== undefined && SUBCOMMAND_PAIR_COMMANDS.has(`${cmd}|${sub}`);
}

function isPlainMapObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array) &&
    !(value instanceof Map) &&
    !(value instanceof Set) &&
    !(value instanceof Date) &&
    !(value instanceof Error) &&
    !isVerbatimString(value)
  );
}

function applyRowCap(
  allRows: Record<string, unknown>[],
  maxRows: number,
  extraMessages?: readonly string[]
): { rows: Record<string, unknown>[]; truncated: boolean; messages: string[] } {
  const messages = extraMessages ? [...extraMessages] : [];
  if (allRows.length > maxRows) {
    messages.push(`Result truncated at ${maxRows} rows (${allRows.length} total).`);
    return { rows: allRows.slice(0, maxRows), truncated: true, messages };
  }
  return { rows: allRows, truncated: false, messages };
}

function buildResult(
  fields: FieldInfo[],
  allRows: Record<string, unknown>[],
  options: MapRedisReplyOptions
): QueryResult {
  const cap =
    options.maxRows !== undefined && options.maxRows >= 0
      ? options.maxRows
      : REDIS_CONSOLE_MAX_ROWS;
  const { rows, truncated, messages } = applyRowCap(allRows, cap, options.messages);
  return {
    rows,
    fields,
    rowCount: rows.length,
    executionTimeMs: options.executionTimeMs,
    sql: options.sql,
    ...(options.sessionDatabase ? { sessionDatabase: options.sessionDatabase } : {}),
    ...(messages.length > 0 ? { messages } : {}),
    ...(truncated ? { truncated: true } : {})
  };
}

/** `FT.SEARCH` and `FT.AGGREGATE` (R11): one row per document or group, one column per field. */
function ftCommand(args: readonly string[]): 'search' | 'aggregate' | null {
  const cmd = args[0]?.toUpperCase();
  if (cmd === 'FT.SEARCH') return 'search';
  if (cmd === 'FT.AGGREGATE') return 'aggregate';
  return null;
}

function ftResult(mapped: FtRows, options: MapRedisReplyOptions): QueryResult {
  const fields: FieldInfo[] = mapped.columns.map(name => ({ name, type: 'TEXT', nullable: true }));
  const rows = mapped.rows.map(row =>
    Object.fromEntries(
      mapped.columns.map(column => [column, column in row ? formatRedisCell(row[column]) : null])
    )
  );
  const messages = [...(options.messages ?? [])];
  if (mapped.total !== null) messages.push(`${mapped.total} matching in all.`);
  if (mapped.cursor !== undefined && mapped.cursor !== '0') {
    messages.push(`More rows: FT.CURSOR READ with cursor ${mapped.cursor}.`);
  }
  return buildResult(fields, rows, { ...options, messages });
}

/** Maps a Redis command reply (RESP2 or RESP3) into a Darang QueryResult. */
export function mapRedisReply(
  reply: unknown,
  commandArgs: readonly string[],
  options: MapRedisReplyOptions
): QueryResult {
  // 1. Nil / null
  if (reply === null || reply === undefined) {
    return buildResult(
      [{ name: 'value', type: 'TEXT', nullable: true }],
      [{ value: '(nil)' }],
      options
    );
  }

  // 2a. FT.SEARCH / FT.AGGREGATE: documents and groups as rows
  const ft = ftCommand(commandArgs);
  if (ft && (Array.isArray(reply) || reply instanceof Map || isPlainMapObject(reply))) {
    return ftResult(
      ft === 'search' ? ftSearchRows(reply, commandArgs) : ftAggregateRows(reply, commandArgs),
      options
    );
  }

  // 2. ZRANGE … WITHSCORES / ZPOPMIN / ZPOPMAX (RESP2 flat pairs or RESP3 nested [member, score] pairs)
  if (isWithScoresCommand(commandArgs) && Array.isArray(reply)) {
    const fields: FieldInfo[] = [
      { name: 'member', type: 'TEXT', nullable: false },
      { name: 'score', type: 'TEXT', nullable: false }
    ];
    const rows: Record<string, unknown>[] = [];
    if (reply.length > 0 && Array.isArray(reply[0])) {
      for (const pair of reply) {
        if (Array.isArray(pair) && pair.length >= 2) {
          rows.push({
            member: formatRedisCell(pair[0]),
            score: formatRedisCell(pair[1])
          });
        } else {
          rows.push({ member: formatRedisCell(pair), score: '(nil)' });
        }
      }
    } else if (reply.length % 2 === 0) {
      for (let i = 0; i < reply.length; i += 2) {
        rows.push({
          member: formatRedisCell(reply[i]),
          score: formatRedisCell(reply[i + 1])
        });
      }
    } else {
      for (let i = 0; i < reply.length; i++) {
        rows.push({ member: formatRedisCell(reply[i]), score: '(nil)' });
      }
    }
    return buildResult(fields, rows, options);
  }

  // 3. RESP3 Map (or plain object map)
  if (reply instanceof Map) {
    const fields: FieldInfo[] = [
      { name: 'field', type: 'TEXT', nullable: false },
      { name: 'value', type: 'TEXT', nullable: true }
    ];
    const rows: Record<string, unknown>[] = [];
    for (const [k, v] of reply.entries()) {
      rows.push({ field: formatRedisScalar(k), value: formatRedisCell(v) });
    }
    return buildResult(fields, rows, options);
  }

  if (isPlainMapObject(reply)) {
    const fields: FieldInfo[] = [
      { name: 'field', type: 'TEXT', nullable: false },
      { name: 'value', type: 'TEXT', nullable: true }
    ];
    const rows: Record<string, unknown>[] = Object.entries(reply).map(([k, v]) => ({
      field: k,
      value: formatRedisCell(v)
    }));
    return buildResult(fields, rows, options);
  }

  // 4. RESP2 pair commands (HGETALL, CONFIG GET, ...)
  if (
    options.respVersion === 2 &&
    Array.isArray(reply) &&
    reply.length % 2 === 0 &&
    isResp2PairCommand(commandArgs)
  ) {
    const fields: FieldInfo[] = [
      { name: 'field', type: 'TEXT', nullable: false },
      { name: 'value', type: 'TEXT', nullable: true }
    ];
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < reply.length; i += 2) {
      rows.push({
        field: formatRedisScalar(reply[i]),
        value: formatRedisCell(reply[i + 1])
      });
    }
    return buildResult(fields, rows, options);
  }

  // 5. Array or Set (including nested arrays like XRANGE, SCAN, ...)
  if (Array.isArray(reply) || reply instanceof Set) {
    const items = reply instanceof Set ? Array.from(reply) : reply;
    const fields: FieldInfo[] = [
      { name: '#', type: 'TEXT', nullable: false },
      { name: 'value', type: 'TEXT', nullable: true }
    ];
    const rows: Record<string, unknown>[] = items.map((item, idx) => ({
      '#': String(idx + 1),
      value: formatRedisCell(item)
    }));
    return buildResult(fields, rows, options);
  }

  // 6. Scalar (simple/bulk/verbatim string, integer, big number, double incl. inf/nan, boolean)
  return buildResult(
    [{ name: 'value', type: 'TEXT', nullable: false }],
    [{ value: formatRedisScalar(reply) }],
    options
  );
}
