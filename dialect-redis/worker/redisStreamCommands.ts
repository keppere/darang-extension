// ──────────────────────────────────────────────
// Pure builders and reply readers for the stream tools (R8 #484). Replies arrive under the binary-safe mapping
// (`redisCommand.ts`): bulk strings as Buffers, numbers as text, RESP3 maps as flat `[k, v, k, v]` arrays, so one reader
// covers RESP2 and RESP3. Ids and counters stay text.
// ──────────────────────────────────────────────

import type {
  RedisStreamAction,
  RedisStreamConsumerInfo,
  RedisStreamGroupInfo,
  RedisStreamInfo,
  RedisStreamPendingEntry,
  RedisStreamTailEntry
} from '@ext/dialect-redis/shared/redisStreams';
import { REDIS_STREAM_TAIL_VALUE_BYTES } from '@ext/dialect-redis/shared/redisStreams';
import type { RedisBytes, RedisFieldValue } from '@ext/dialect-redis/shared/redisKeys';
import { fromBase64Key, replyBytes, replyText, toRedisBytes } from './redisBytes';

export type RedisStreamArg = string | Buffer;

function list(reply: unknown, what: string): unknown[] {
  if (!Array.isArray(reply)) throw new Error(`${what} returned an unexpected reply.`);
  return reply;
}

/** A flat `[name, value, …]` reply (RESP2 arrays and RESP3 maps alike) as a lookup by name. */
export function flatMap(reply: unknown, what: string): Map<string, unknown> {
  const items = list(reply, what);
  const out = new Map<string, unknown>();
  for (let i = 0; i + 1 < items.length; i += 2) out.set(replyText(items[i]), items[i + 1]);
  return out;
}

function text(map: Map<string, unknown>, field: string): string {
  const value = map.get(field);
  return value === undefined || value === null ? '' : replyText(value);
}

function optionalText(map: Map<string, unknown>, field: string): string | null {
  const value = map.get(field);
  return value === undefined || value === null ? null : replyText(value);
}

function bytes(value: unknown): RedisBytes {
  return toRedisBytes(replyBytes(value));
}

/** `[id, [field, value, …]]` → the entry's id, or null for a nil entry (an empty stream's first/last entry). */
function entryId(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  return replyText(value[0]);
}

// ── commands ──

/** The command a stream write runs. Group and consumer names arrive as base64 bytes. */
export function streamActionCommand(key: Buffer, action: RedisStreamAction): RedisStreamArg[] {
  switch (action.kind) {
    case 'ack':
      return ['XACK', key, fromBase64Key(action.group), ...action.ids];
    case 'claim':
      return [
        'XCLAIM',
        key,
        fromBase64Key(action.group),
        fromBase64Key(action.consumer),
        String(action.minIdleMs),
        ...action.ids,
        'JUSTID'
      ];
    case 'autoclaim':
      return [
        'XAUTOCLAIM',
        key,
        fromBase64Key(action.group),
        fromBase64Key(action.consumer),
        String(action.minIdleMs),
        action.start,
        'COUNT',
        String(action.count),
        'JUSTID'
      ];
    case 'groupCreate':
      return [
        'XGROUP',
        'CREATE',
        key,
        fromBase64Key(action.group),
        action.id,
        ...(action.mkstream ? ['MKSTREAM'] : [])
      ];
    case 'groupDestroy':
      return ['XGROUP', 'DESTROY', key, fromBase64Key(action.group)];
    case 'groupSetId':
      return ['XGROUP', 'SETID', key, fromBase64Key(action.group), action.id];
    case 'consumerDelete':
      return [
        'XGROUP',
        'DELCONSUMER',
        key,
        fromBase64Key(action.group),
        fromBase64Key(action.consumer)
      ];
    case 'trim':
      return [
        'XTRIM',
        key,
        action.strategy === 'maxlen' ? 'MAXLEN' : 'MINID',
        ...(action.approximate ? ['~'] : []),
        action.threshold
      ];
  }
}

/** XPENDING's extended form: one page after `after` (exclusive, Redis 6.2+), optionally one consumer's and idle ones. */
export function pendingPageCommand(
  key: Buffer,
  group: string,
  opts: { after?: string; count: number; consumer?: string; minIdleMs?: number }
): RedisStreamArg[] {
  return [
    'XPENDING',
    key,
    fromBase64Key(group),
    ...(opts.minIdleMs !== undefined && opts.minIdleMs > 0 ? ['IDLE', String(opts.minIdleMs)] : []),
    opts.after ? `(${opts.after}` : '-',
    '+',
    String(opts.count),
    ...(opts.consumer ? [fromBase64Key(opts.consumer)] : [])
  ];
}

// ── replies ──

export function readStreamInfo(reply: unknown): RedisStreamInfo {
  const map = flatMap(reply, 'XINFO STREAM');
  return {
    length: text(map, 'length'),
    groups: text(map, 'groups'),
    lastGeneratedId: text(map, 'last-generated-id'),
    firstEntryId: entryId(map.get('first-entry')),
    lastEntryId: entryId(map.get('last-entry')),
    maxDeletedEntryId: optionalText(map, 'max-deleted-entry-id'),
    entriesAdded: optionalText(map, 'entries-added'),
    radixTreeKeys: optionalText(map, 'radix-tree-keys')
  };
}

export function readStreamGroups(reply: unknown): RedisStreamGroupInfo[] {
  return list(reply, 'XINFO GROUPS').map(row => {
    const map = flatMap(row, 'XINFO GROUPS');
    return {
      name: bytes(map.get('name')),
      consumers: text(map, 'consumers'),
      pending: text(map, 'pending'),
      lastDeliveredId: text(map, 'last-delivered-id'),
      entriesRead: optionalText(map, 'entries-read'),
      lag: optionalText(map, 'lag')
    };
  });
}

export function readStreamConsumers(reply: unknown): RedisStreamConsumerInfo[] {
  return list(reply, 'XINFO CONSUMERS').map(row => {
    const map = flatMap(row, 'XINFO CONSUMERS');
    return {
      name: bytes(map.get('name')),
      pending: text(map, 'pending'),
      idleMs: text(map, 'idle'),
      inactiveMs: optionalText(map, 'inactive')
    };
  });
}

/** `XPENDING key group`: `[count, min id, max id, [[consumer, count], …]]`, nils when nothing is pending. */
export function readPendingSummary(reply: unknown): {
  total: string;
  minId: string | null;
  maxId: string | null;
  consumers: { name: RedisBytes; pending: string }[];
} {
  const [total, minId, maxId, consumers] = list(reply, 'XPENDING');
  const rows = Array.isArray(consumers) ? consumers : [];
  return {
    total: replyText(total ?? '0'),
    minId: minId === null || minId === undefined ? null : replyText(minId),
    maxId: maxId === null || maxId === undefined ? null : replyText(maxId),
    consumers: rows.map(row => {
      const [name, pending] = list(row, 'XPENDING');
      return { name: bytes(name), pending: replyText(pending) };
    })
  };
}

/** XPENDING's extended form: `[[id, consumer, idle ms, deliveries], …]`. */
export function readPendingEntries(reply: unknown): RedisStreamPendingEntry[] {
  return list(reply, 'XPENDING').map(row => {
    const [id, consumer, idle, deliveries] = list(row, 'XPENDING');
    return {
      id: replyText(id),
      consumer: bytes(consumer),
      idleMs: replyText(idle),
      deliveries: replyText(deliveries)
    };
  });
}

/** `XCLAIM … JUSTID`: the ids moved. */
export function readClaimedIds(reply: unknown): string[] {
  return list(reply, 'XCLAIM').map(id => replyText(id));
}

/** `XAUTOCLAIM … JUSTID`: `[next start, [ids], [deleted ids] (7.0+)]`. */
export function readAutoclaim(reply: unknown): { nextStart: string; ids: string[] } {
  const [next, ids] = list(reply, 'XAUTOCLAIM');
  return { nextStart: replyText(next), ids: list(ids, 'XAUTOCLAIM').map(id => replyText(id)) };
}

/** The newest id from `XREVRANGE key + - COUNT 1`, or `0-0` for an empty or missing stream. */
export function readNewestId(reply: unknown): string {
  const [entry] = list(reply, 'XREVRANGE');
  return entryId(entry) ?? '0-0';
}

function cutBytes(value: unknown): { bytes: RedisBytes; cut: boolean } {
  const buf = replyBytes(value);
  if (buf.byteLength <= REDIS_STREAM_TAIL_VALUE_BYTES)
    return { bytes: toRedisBytes(buf), cut: false };
  const shown = buf.subarray(0, REDIS_STREAM_TAIL_VALUE_BYTES);
  return { bytes: toRedisBytes(shown, { truncated: true }), cut: true };
}

/**
 * `XREAD … STREAMS key id` for one key: nil on a timeout; RESP2 `[[key, entries]]`; RESP3 a map, so `[key, entries]`.
 * Each entry is `[id, [field, value, …]]`; a field or value is cut for display past the tail limit.
 */
export function readTailEntries(
  reply: unknown,
  now = Date.now()
): { entries: RedisStreamTailEntry[]; byteSizes: number[] } {
  if (reply === null || reply === undefined) return { entries: [], byteSizes: [] };
  const outer = list(reply, 'XREAD');
  if (outer.length === 0) return { entries: [], byteSizes: [] };
  const rows = Array.isArray(outer[0]) ? list(outer[0], 'XREAD')[1] : outer[1];
  const entries: RedisStreamTailEntry[] = [];
  const byteSizes: number[] = [];
  for (const row of list(rows, 'XREAD')) {
    const [id, flat] = list(row, 'XREAD');
    const items = Array.isArray(flat) ? flat : [];
    const fields: RedisFieldValue[] = [];
    let truncated = false;
    let size = 64;
    for (let i = 0; i + 1 < items.length; i += 2) {
      const field = cutBytes(items[i]);
      const value = cutBytes(items[i + 1]);
      truncated ||= field.cut || value.cut;
      size += field.bytes.bytes.length + value.bytes.bytes.length;
      fields.push({ field: field.bytes, value: value.bytes });
    }
    entries.push({
      id: replyText(id),
      fields,
      ...(truncated && { truncated: true }),
      receivedAt: now
    });
    byteSizes.push(size);
  }
  return { entries, byteSizes };
}
