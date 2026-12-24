// ──────────────────────────────────────────────
// How the assistant reads a Redis or Valkey server: the words it is told, its sample query, the reads it may
// not run, and its replies as records without the server's own passwords.
// ──────────────────────────────────────────────

import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import { canonicalRedisCommandKey } from './redisCommandCatalog';
import {
  TRANSACTION_FRAME_COMMANDS,
  getConsoleDisallowedReason,
  getRedisConfirmationReason,
  requiresRedisConfirmation
} from './redisCommandClassifier';
import { REDIS_REDACTED, isSecretConfigParam, redactRedisArgs } from './redisRedactor';
import { tokenizeRedisDocument } from './redisTokenizer';

export const REDIS_READ_STATEMENT =
  'one Redis command that only reads, such as GET, HGETALL, LRANGE, ZRANGE, SCAN, TYPE or TTL, one per line';

export const REDIS_SAMPLE_TARGET =
  'a key name or a glob pattern such as user:*, and the result is example key names found by one short SCAN (none found does not prove there is none; key values are not included)';

/** Keys one sample SCAN looks at: enough to meet a common pattern, too few to be felt by the server. */
const SAMPLE_SCAN_COUNT = 1_000;

/** One argument of a console command, quoted so that no text can end it or start another command. */
export function quoteRedisArgument(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (char === '\\' || char === '"') out += `\\${char}`;
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += char;
  }
  return `"${out}"`;
}

export function redisSampleQuery(pattern: string): string {
  return `SCAN 0 MATCH ${quoteRedisArgument(pattern)} COUNT ${SAMPLE_SCAN_COUNT}`;
}

// ── Reads the assistant may not run ───────────────────────

const SCRIPT_READS: ReadonlySet<string> = new Set(['EVAL_RO', 'EVALSHA_RO', 'FCALL_RO']);

/** `XREAD … BLOCK ms … STREAMS …`: after STREAMS the words are key names. */
function blocksOnStreams(args: readonly string[]): boolean {
  const words = args.map(arg => arg.toUpperCase());
  const streams = words.indexOf('STREAMS');
  const block = words.indexOf('BLOCK');
  return block !== -1 && (streams === -1 || block < streams);
}

function refuseCommand(args: readonly string[]): string | undefined {
  const name = args[0]?.toUpperCase() ?? '';
  const display = canonicalRedisCommandKey(args).replace('|', ' ');
  if (name === 'WAIT' || name === 'WAITAOF') {
    return `${display} waits for other servers, so it was not run.`;
  }
  if (name === 'XREAD' && blocksOnStreams(args)) {
    return 'XREAD with BLOCK waits for new entries, so it was not run. Leave BLOCK out.';
  }
  if (SCRIPT_READS.has(name)) {
    return `${display} runs a script, which can hold up the whole server, so it was not run.`;
  }
  if (TRANSACTION_FRAME_COMMANDS.has(name)) {
    return `${display} belongs to a transaction, which reads do not need. Send the reads alone.`;
  }
  if (requiresRedisConfirmation(args)) {
    return `${display} needs the user's confirmation, so it was not run. ${getRedisConfirmationReason(args)}`;
  }
  return getConsoleDisallowedReason(args) ?? undefined;
}

/**
 * Why the assistant may not run a text the read-only guard allows. Nobody may be there to stop a command that waits
 * or to confirm one that is confirmed in the console, also where the connection has confirmations turned off.
 */
export function refuseRedisRead(query: string): string | undefined {
  for (const { args } of tokenizeRedisDocument(query)) {
    const reason = refuseCommand(args);
    if (reason) return reason;
  }
  return undefined;
}

// ── Replies as records ────────────────────────────────────

type Row = Record<string, unknown>;

function withRows(result: QueryResult, rows: Row[], notes: string[] = []): QueryResult {
  const names = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const fields: FieldInfo[] = names.map(name => ({ name, type: 'TEXT', nullable: true }));
  const messages = [...(result.messages ?? []), ...notes];
  return {
    ...result,
    rows,
    fields,
    rowCount: rows.length,
    ...(messages.length > 0 ? { messages } : {})
  };
}

/** The list a mapped reply holds as JSON text in one cell. */
function listIn(cell: unknown): unknown[] | undefined {
  if (typeof cell !== 'string' || !cell.startsWith('[')) return undefined;
  try {
    const list: unknown = JSON.parse(cell);
    return Array.isArray(list) ? list : undefined;
  } catch {
    return undefined; // a value that only starts like a list
  }
}

function pairs(flat: readonly unknown[], first: string, second: string): Row[] | undefined {
  if (flat.length % 2 !== 0) return undefined;
  return Array.from({ length: flat.length / 2 }, (_, i) => ({
    [first]: flat[2 * i],
    [second]: flat[2 * i + 1]
  }));
}

const SCAN_RECORDS: Readonly<
  Record<string, (items: unknown[], args: readonly string[]) => Row[] | undefined>
> = {
  SCAN: keys => keys.map(key => ({ key })),
  SSCAN: members => members.map(member => ({ member })),
  ZSCAN: flat => pairs(flat, 'member', 'score'),
  HSCAN: (flat, args) =>
    args.slice(3).some(arg => arg.toUpperCase() === 'NOVALUES')
      ? flat.map(field => ({ field }))
      : pairs(flat, 'field', 'value')
};

/** A `*SCAN` reply is the next cursor, then the whole page in one cell. */
function unwrapScan(result: QueryResult, args: readonly string[]): QueryResult | undefined {
  const [cursor, page] = result.rows;
  const items = listIn(page?.value);
  const rows = items && SCAN_RECORDS[args[0].toUpperCase()](items, args);
  if (!rows) return undefined;
  const next = String(cursor.value);
  return withRows(result, rows, [
    next === '0'
      ? 'The server has no further page (cursor 0).'
      : `The server has more: the next cursor is ${next}.`
  ]);
}

/** `[id, [field, value, …]]` as one row. A field named like a column that is taken gets a trailing `_`. */
function entryRow(entry: unknown, stream?: string): Row | undefined {
  if (!Array.isArray(entry) || entry.length !== 2) return undefined;
  const [id, flat] = entry as [unknown, unknown];
  if (!Array.isArray(flat) || flat.length % 2 !== 0) return undefined;
  const row = new Map<string, unknown>(stream === undefined ? [] : [['stream', stream]]);
  row.set('id', id);
  for (let i = 0; i < flat.length; i += 2) {
    let name = String(flat[i]);
    while (row.has(name)) name += '_';
    row.set(name, flat[i + 1]);
  }
  return Object.fromEntries(row);
}

const allRows = (rows: (Row | undefined)[]): Row[] | undefined =>
  rows.every(row => row !== undefined) ? rows : undefined;

function unwrapRange(result: QueryResult): QueryResult | undefined {
  const rows = allRows(result.rows.map(row => entryRow(listIn(row.value))));
  return rows && withRows(result, rows);
}

/** `XREAD`: per stream its entries, as map rows (RESP3) or `[stream, entries]` lists (RESP2). */
function unwrapStreams(result: QueryResult): QueryResult | undefined {
  const rows: (Row | undefined)[] = [];
  for (const row of result.rows) {
    const cell = listIn(row.value);
    const [stream, entries] = 'field' in row ? [row.field, cell] : (cell ?? []);
    if (!Array.isArray(entries)) return undefined;
    rows.push(...entries.map(entry => entryRow(entry, String(stream))));
  }
  const records = allRows(rows);
  return records && withRows(result, records);
}

const mapCells = (result: QueryResult, change: (cell: unknown, row: Row) => unknown) => ({
  ...result,
  rows: result.rows.map(row => ({ ...row, value: change(row.value, row) }))
});

/** A reply row that does not say which parameter it is counts as a password. An empty value is no password set. */
const maskConfig = (result: QueryResult): QueryResult =>
  mapCells(result, (value, { field }) =>
    value === '' || (typeof field === 'string' && !isSecretConfigParam(field))
      ? value
      : REDIS_REDACTED
  );

const maskPasswordHashes = (result: QueryResult): QueryResult =>
  mapCells(result, value =>
    typeof value === 'string' ? value.replace(/\b[0-9a-f]{64}\b/gi, REDIS_REDACTED) : value
  );

/** Each entry holds the arguments of a slow command. Older servers record the passwords among them. */
const maskSlowLog = (result: QueryResult): QueryResult =>
  mapCells(result, value => {
    const entry = listIn(value);
    const args = entry?.[3];
    if (!entry || !Array.isArray(args)) return value;
    const masked = redactRedisArgs(args.map(String));
    return JSON.stringify(entry.map((part, i) => (i === 3 ? masked : part)));
  });

function readableResult(result: QueryResult, args: readonly string[]): QueryResult {
  switch (canonicalRedisCommandKey(args)) {
    case 'CONFIG|GET':
      return maskConfig(result);
    case 'ACL|LIST':
    case 'ACL|GETUSER':
      return maskPasswordHashes(result);
    case 'SLOWLOG|GET':
      return maskSlowLog(result);
    case 'SCAN':
    case 'HSCAN':
    case 'SSCAN':
    case 'ZSCAN':
      return unwrapScan(result, args) ?? result;
    case 'XRANGE':
    case 'XREVRANGE':
      return unwrapRange(result) ?? result;
    case 'XREAD':
      return unwrapStreams(result) ?? result;
    default:
      return result;
  }
}

/** The replies to `query` for the model: a record per row, and none of the server's own passwords. */
export function redisReadResults(query: string, results: QueryResult[]): QueryResult[] {
  const commands = tokenizeRedisDocument(query);
  if (commands.length !== results.length) {
    throw new Error('The replies do not match the commands, so they are not shown.');
  }
  return results.map((result, i) => readableResult(result, commands[i].args));
}
