// ──────────────────────────────────────────────
// Redis Streams tools: what the stream viewer reads (XINFO STREAM, groups,
// consumers, XPENDING), the writes it can run (XACK, XCLAIM, XAUTOCLAIM, XGROUP, XTRIM; XADD and XDEL stay with R4's
// edits), the live tail over a dialect stream port, and the checks main runs on each request.
// Stream ids stay strings end to end: a millisecond part above 2^53 must not pass through `Number`.
// Process-neutral: no Node, Electron or React imports.
// ──────────────────────────────────────────────

import type { DialectStreamMessage, DialectStreamPortHandoff } from '@host/shared/dialects';
import { isRecord } from '@shared/utils/guards';
import { invalidRedisRequest, parseKeyRequest } from './ops';
import type { RedisBytes, RedisFieldValue, RedisKeyRequest } from './redisKeys';

/** Extension port event carrying each stream tail's transferred `MessagePort`. */
export const REDIS_STREAM_PORT_EVENT = 'redis:stream-port' as const;

/** Most pending entries one XPENDING page reads. */
export const REDIS_STREAM_PENDING_MAX = 500;
/** Most ids one XACK or XCLAIM takes. */
export const REDIS_STREAM_IDS_MAX = 1000;
/** Most entries one XAUTOCLAIM call moves. */
export const REDIS_STREAM_AUTOCLAIM_MAX = 1000;
/** A tail entry's field or value longer than this is cut for display (the entry says so). */
export const REDIS_STREAM_TAIL_VALUE_BYTES = 16 * 1024;
/** A group or consumer name is at most this long (base64 of the bytes). */
const MAX_NAME_BASE64_LENGTH = 4096;
/** Idle times are milliseconds; a week of idle is far below this cap. */
const MAX_IDLE_MS = 365 * 24 * 60 * 60 * 1000;

const STREAM_ID = /^\d{1,20}-\d{1,20}$/;
/** A full id, or the millisecond part alone (Redis reads `5` as `5-0` for ranges, claims and trims). */
const STREAM_ID_OR_MS = /^\d{1,20}(?:-\d{1,20})?$/;
const DECIMAL = /^\d{1,20}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** `XINFO STREAM`: counters as text, so 64-bit values stay exact. Fields added in Redis 7.0 are null before it. */
export interface RedisStreamInfo {
  length: string;
  groups: string;
  lastGeneratedId: string;
  firstEntryId: string | null;
  lastEntryId: string | null;
  maxDeletedEntryId: string | null;
  entriesAdded: string | null;
  radixTreeKeys: string | null;
}

/** One `XINFO GROUPS` row. `entriesRead` and `lag` are null before Redis 7.0, and `lag` when the server cannot tell. */
export interface RedisStreamGroupInfo {
  name: RedisBytes;
  consumers: string;
  pending: string;
  lastDeliveredId: string;
  entriesRead: string | null;
  lag: string | null;
}

/** One `XINFO CONSUMERS` row. `inactiveMs` is null before Redis 7.2 (and -1 when the consumer never read). */
export interface RedisStreamConsumerInfo {
  name: RedisBytes;
  pending: string;
  idleMs: string;
  inactiveMs: string | null;
}

export interface RedisStreamOverview {
  info: RedisStreamInfo;
  groups: RedisStreamGroupInfo[];
}

export interface RedisStreamGroupRequest extends RedisKeyRequest {
  /** The group name's bytes, base64 (`RedisBytes.bytes`). */
  group: string;
}

export interface RedisStreamPendingRequest extends RedisStreamGroupRequest {
  /** Start after this id (the previous page's last id); from the start when absent. */
  after?: string;
  count: number;
  /** Only this consumer's entries (name bytes, base64). */
  consumer?: string;
  /** Only entries idle at least this long (Redis 6.2+). */
  minIdleMs?: number;
}

export interface RedisStreamPendingEntry {
  id: string;
  consumer: RedisBytes;
  idleMs: string;
  deliveries: string;
}

/** The group's whole pending list in short (`XPENDING key group`) and one page of its entries. */
export interface RedisStreamPendingPage {
  total: string;
  minId: string | null;
  maxId: string | null;
  consumers: { name: RedisBytes; pending: string }[];
  entries: RedisStreamPendingEntry[];
  /** The id to pass as `after` for the next page; null on the last page. */
  nextAfter: string | null;
}

/** A write the stream tools run. Group and consumer names are base64 bytes. */
export type RedisStreamAction =
  | { kind: 'ack'; group: string; ids: string[] }
  | { kind: 'claim'; group: string; consumer: string; minIdleMs: number; ids: string[] }
  | {
      kind: 'autoclaim';
      group: string;
      consumer: string;
      minIdleMs: number;
      start: string;
      count: number;
    }
  /** `id` is `$` (only new entries), `0` (the whole stream) or an entry id. */
  | { kind: 'groupCreate'; group: string; id: string; mkstream: boolean }
  | { kind: 'groupDestroy'; group: string }
  | { kind: 'groupSetId'; group: string; id: string }
  | { kind: 'consumerDelete'; group: string; consumer: string }
  | { kind: 'trim'; strategy: 'maxlen' | 'minid'; threshold: string; approximate: boolean };

export type RedisStreamActionKind = RedisStreamAction['kind'];

export interface RedisStreamActionRequest extends RedisKeyRequest {
  action: RedisStreamAction;
}

/**
 * What a stream write did: `count` is the entries acknowledged, claimed or trimmed, the pending entries a deleted
 * consumer dropped, or 1/0 for a group change. A claim lists the ids it moved; XAUTOCLAIM also where to go on from
 * (`0-0` when it reached the end).
 */
export interface RedisStreamActionResult {
  count: string;
  ids?: string[];
  nextStart?: string;
}

export interface RedisStreamTailOpenRequest extends RedisKeyRequest {
  /** `$` for entries added from now on, or the id to read after. */
  from: string;
}

export interface RedisStreamTailEntry {
  id: string;
  fields: RedisFieldValue[];
  /** True when a field or value was cut to `REDIS_STREAM_TAIL_VALUE_BYTES` for display. */
  truncated?: boolean;
  receivedAt: number;
}

export interface RedisStreamTailCloseRequest {
  connectionId: string;
  streamId: string;
}

// ── main-side request checks ──

const invalid = invalidRedisRequest;

function name(value: unknown, what: string): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value.length > MAX_NAME_BASE64_LENGTH ||
    !BASE64.test(value)
  ) {
    throw invalid(`${what} must be a non-empty base64 name`);
  }
  return value;
}

function streamId(value: unknown, what: string, pattern = STREAM_ID): string {
  if (typeof value !== 'string' || !pattern.test(value))
    throw invalid(`${what} must be a stream id`);
  return value;
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > REDIS_STREAM_IDS_MAX) {
    throw invalid(`ids must be a list of 1 to ${REDIS_STREAM_IDS_MAX} stream ids`);
  }
  return value.map(id => streamId(id, 'each id', STREAM_ID_OR_MS));
}

function intIn(value: unknown, min: number, max: number, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${what} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

/** `$`, `0` or an entry id: where a new group starts reading, or where SETID moves it. */
function groupStartId(value: unknown): string {
  if (value === '$') return value;
  return streamId(value, 'id', STREAM_ID_OR_MS);
}

export function parseStreamGroupRequest(req: unknown): RedisStreamGroupRequest {
  const base = parseKeyRequest(req);
  return { ...base, group: name((req as Record<string, unknown>).group, 'group') };
}

export function parseStreamPendingRequest(req: unknown): RedisStreamPendingRequest {
  const base = parseStreamGroupRequest(req);
  const r = req as Record<string, unknown>;
  return {
    ...base,
    count: intIn(r.count, 1, REDIS_STREAM_PENDING_MAX, 'count'),
    ...(r.after !== undefined && { after: streamId(r.after, 'after') }),
    ...(r.consumer !== undefined && { consumer: name(r.consumer, 'consumer') }),
    ...(r.minIdleMs !== undefined && { minIdleMs: intIn(r.minIdleMs, 0, MAX_IDLE_MS, 'minIdleMs') })
  };
}

function parseAction(value: unknown): RedisStreamAction {
  if (!isRecord(value)) throw invalid('action must be an object');
  switch (value.kind) {
    case 'ack':
      return { kind: 'ack', group: name(value.group, 'group'), ids: ids(value.ids) };
    case 'claim':
      return {
        kind: 'claim',
        group: name(value.group, 'group'),
        consumer: name(value.consumer, 'consumer'),
        minIdleMs: intIn(value.minIdleMs, 0, MAX_IDLE_MS, 'minIdleMs'),
        ids: ids(value.ids)
      };
    case 'autoclaim':
      return {
        kind: 'autoclaim',
        group: name(value.group, 'group'),
        consumer: name(value.consumer, 'consumer'),
        minIdleMs: intIn(value.minIdleMs, 0, MAX_IDLE_MS, 'minIdleMs'),
        start: streamId(value.start, 'start', STREAM_ID_OR_MS),
        count: intIn(value.count, 1, REDIS_STREAM_AUTOCLAIM_MAX, 'count')
      };
    case 'groupCreate':
      if (typeof value.mkstream !== 'boolean') throw invalid('mkstream must be true or false');
      return {
        kind: 'groupCreate',
        group: name(value.group, 'group'),
        id: groupStartId(value.id),
        mkstream: value.mkstream
      };
    case 'groupDestroy':
      return { kind: 'groupDestroy', group: name(value.group, 'group') };
    case 'groupSetId':
      return { kind: 'groupSetId', group: name(value.group, 'group'), id: groupStartId(value.id) };
    case 'consumerDelete':
      return {
        kind: 'consumerDelete',
        group: name(value.group, 'group'),
        consumer: name(value.consumer, 'consumer')
      };
    case 'trim': {
      if (value.strategy !== 'maxlen' && value.strategy !== 'minid') {
        throw invalid('strategy must be "maxlen" or "minid"');
      }
      if (typeof value.approximate !== 'boolean')
        throw invalid('approximate must be true or false');
      const threshold =
        value.strategy === 'maxlen'
          ? (() => {
              if (typeof value.threshold !== 'string' || !DECIMAL.test(value.threshold)) {
                throw invalid('a MAXLEN threshold must be a whole number');
              }
              return value.threshold;
            })()
          : streamId(value.threshold, 'a MINID threshold', STREAM_ID_OR_MS);
      return {
        kind: 'trim',
        strategy: value.strategy,
        threshold,
        approximate: value.approximate
      };
    }
    default:
      throw invalid('action kind is not known');
  }
}

export function parseStreamActionRequest(req: unknown): RedisStreamActionRequest {
  const base = parseKeyRequest(req);
  return { ...base, action: parseAction((req as Record<string, unknown>).action) };
}

export function parseStreamTailOpenRequest(req: unknown): RedisStreamTailOpenRequest {
  const base = parseKeyRequest(req);
  const from = (req as Record<string, unknown>).from;
  return { ...base, from: from === '$' ? '$' : streamId(from, 'from') };
}

export function parseStreamTailCloseRequest(req: unknown): RedisStreamTailCloseRequest {
  if (!isRecord(req)) throw invalid('the request must be an object');
  for (const field of ['connectionId', 'streamId'] as const) {
    const value = req[field];
    if (typeof value !== 'string' || value === '' || value.length > 128) {
      throw invalid(`${field} must be a non-empty string of at most 128 characters`);
    }
  }
  return { connectionId: req.connectionId as string, streamId: req.streamId as string };
}

// ── renderer-side port message checks ──

function isRedisBytes(value: unknown): value is RedisBytes {
  return (
    isRecord(value) &&
    typeof value.bytes === 'string' &&
    typeof value.display === 'string' &&
    typeof value.isUtf8 === 'boolean'
  );
}

export function isRedisStreamTailEntry(value: unknown): value is RedisStreamTailEntry {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    STREAM_ID.test(value.id) &&
    Array.isArray(value.fields) &&
    value.fields.every(
      field => isRecord(field) && isRedisBytes(field.field) && isRedisBytes(field.value)
    ) &&
    (value.truncated === undefined || typeof value.truncated === 'boolean') &&
    typeof value.receivedAt === 'number' &&
    Number.isFinite(value.receivedAt)
  );
}

/** Validates an untrusted `MessageEvent.data` payload received over a stream tail's MessagePort. */
export function isRedisStreamTailMessage(
  value: unknown
): value is DialectStreamMessage<RedisStreamTailEntry> {
  if (!isRecord(value)) return false;
  if (value.kind === 'batch') {
    return (
      typeof value.seq === 'number' &&
      Number.isSafeInteger(value.seq) &&
      value.seq > 0 &&
      typeof value.dropped === 'number' &&
      Number.isSafeInteger(value.dropped) &&
      value.dropped >= 0 &&
      Array.isArray(value.items) &&
      value.items.every(isRedisStreamTailEntry)
    );
  }
  if (value.kind === 'end') {
    return (
      (value.error === undefined || typeof value.error === 'string') &&
      (value.errorCode === undefined || typeof value.errorCode === 'string')
    );
  }
  return false;
}

export function isRedisStreamPortHandoff(value: unknown): value is DialectStreamPortHandoff {
  return (
    isRecord(value) &&
    typeof value.requestId === 'string' &&
    value.requestId.length > 0 &&
    typeof value.streamId === 'string' &&
    value.streamId.length > 0
  );
}

/** Compares two stream ids numerically, as text (either part may pass 2^53). */
export function compareStreamIds(a: string, b: string): number {
  const [aMs = '0', aSeq = '0'] = a.split('-');
  const [bMs = '0', bSeq = '0'] = b.split('-');
  return compareDecimal(aMs, bMs) || compareDecimal(aSeq, bSeq);
}

function compareDecimal(a: string, b: string): number {
  const x = a.replace(/^0+(?=\d)/, '');
  const y = b.replace(/^0+(?=\d)/, '');
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  return x < y ? -1 : x > y ? 1 : 0;
}
