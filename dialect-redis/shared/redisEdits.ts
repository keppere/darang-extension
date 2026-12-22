// ──────────────────────────────────────────────
// The key browser's writes: per-type value edits, new keys, TTL, rename and
// delete. Every key, field, member and value is base64 bytes (`RedisBytes.bytes`); scores, indexes and TTLs are text.
// An edit carries what the editor loaded (`expected`), and the worker compares it under `WATCH` before it writes.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { invalidRedisRequest, parseKeyRequest } from './ops';
import type { RedisKeyRequest } from './redisKeys';

/** One value edit on an existing key. `expected` is what the editor showed; a different value fails the save. */
export type RedisValueEdit =
  /** The whole string (strings over the 1 MB read limit are read-only). */
  | { kind: 'string.set'; value: string; expected: string }
  /** `expected` null: a new field, which must not exist yet. */
  | { kind: 'hash.set'; field: string; value: string; expected: string | null }
  | { kind: 'hash.delete'; field: string; expected: string }
  /** Keeps the field's TTL (Redis 7.4+); refuses to replace an existing `newField`. */
  | { kind: 'hash.rename'; field: string; newField: string; expected: string }
  | { kind: 'list.set'; index: string; value: string; expected: string }
  | { kind: 'list.push'; side: 'head' | 'tail'; values: string[] }
  /** Removes the element at `index` (only that one), after checking it still is `expected`. */
  | { kind: 'list.remove'; index: string; expected: string }
  | { kind: 'set.add'; members: string[] }
  | { kind: 'set.remove'; member: string }
  /** `expected` null: a new member, which must not exist yet; otherwise the score the editor showed. */
  | { kind: 'zset.set'; member: string; score: string; expected: string | null }
  | { kind: 'zset.remove'; member: string; expected: string }
  | { kind: 'stream.add'; fields: { field: string; value: string }[]; id?: string }
  | { kind: 'stream.delete'; id: string };

export type RedisValueEditKind = RedisValueEdit['kind'];

export interface RedisEditValueRequest extends RedisKeyRequest {
  edit: RedisValueEdit;
}

/** The first value of a new key, by type. */
export type RedisNewKeyValue =
  | { type: 'string'; value: string }
  | { type: 'hash'; field: string; value: string }
  | { type: 'list'; values: string[] }
  | { type: 'set'; members: string[] }
  | { type: 'zset'; member: string; score: string }
  | { type: 'stream'; fields: { field: string; value: string }[] };

export type RedisNewKeyType = RedisNewKeyValue['type'];

export const REDIS_NEW_KEY_TYPES: readonly RedisNewKeyType[] = [
  'string',
  'hash',
  'list',
  'set',
  'zset',
  'stream'
];

export interface RedisCreateKeyRequest extends RedisKeyRequest {
  value: RedisNewKeyValue;
  /** Milliseconds; absent: no expiry. */
  ttlMs?: string;
}

export interface RedisSetTtlRequest extends RedisKeyRequest {
  /** Milliseconds from now; null removes the expiry (`PERSIST`). */
  ttlMs: string | null;
}

export interface RedisRenameKeyRequest extends RedisKeyRequest {
  newKey: string;
  /** False (default): `RENAMENX`, refused when `newKey` exists. True: `RENAME`, replacing it. */
  overwrite?: boolean;
}

/** The outcome of a write: `applied` false only for a no-op the server reported (nothing to change). */
export interface RedisEditResult {
  applied: boolean;
}

/** What the worker says when a save lost the race: the key changed since the editor loaded it. */
export const REDIS_CONFLICT_MESSAGE =
  'This key changed since it was loaded. Reload it and try again.';
/** A new key or field name that is already taken. */
export const REDIS_KEY_EXISTS_MESSAGE = 'A key with this name already exists.';
export const REDIS_FIELD_EXISTS_MESSAGE =
  'That name is already taken in this key. Reload it to see the current value.';
export const REDIS_RENAME_EXISTS_MESSAGE = 'A key with the new name already exists.';

/**
 * The code of a write failure from its message: only the message crosses IPC to the window, so the editors tell a
 * conflict (reload) and a taken name (offer to replace) apart by the worker's own wording.
 */
export function redisEditFailureCode(
  message: string
): 'REDIS_CONFLICT' | 'REDIS_EXISTS' | undefined {
  if (message.includes(REDIS_CONFLICT_MESSAGE)) return 'REDIS_CONFLICT';
  if (
    message.includes(REDIS_KEY_EXISTS_MESSAGE) ||
    message.includes(REDIS_FIELD_EXISTS_MESSAGE) ||
    message.includes(REDIS_RENAME_EXISTS_MESSAGE)
  ) {
    return 'REDIS_EXISTS';
  }
  return undefined;
}

/** Most elements one list push, set add or stream add takes (the editor adds one at a time; a paste may add a few). */
export const REDIS_EDIT_MAX_ITEMS = 1000;
/** A value written from the editor is at most this big (the string reader shows 1 MB; larger values are read-only). */
export const REDIS_EDIT_MAX_VALUE_BASE64 = Math.ceil((1024 * 1024) / 3) * 4;
/** The largest TTL the editor sets: 100 years in ms, far below 2^53. */
export const REDIS_MAX_TTL_MS = 100 * 365 * 24 * 3600 * 1000;

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const INDEX = /^-?\d{1,15}$/;
const STREAM_ID = /^\d{1,20}-\d{1,20}$/;
/** A new stream entry's id: `*`, `<ms>-*` or an explicit id. */
const NEW_STREAM_ID = /^(?:\*|\d{1,20}-(?:\d{1,20}|\*))$/;
/** Redis parses a score as a double: a finite decimal or exponent number, or `+inf`/`-inf`. */
const SCORE = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[+-]?inf)$/i;
const TTL = /^\d{1,15}$/;

const invalid = invalidRedisRequest;

function bytes(value: unknown, what: string, { allowEmpty = true } = {}): string {
  if (
    typeof value !== 'string' ||
    value.length > REDIS_EDIT_MAX_VALUE_BASE64 ||
    !BASE64.test(value) ||
    (!allowEmpty && value === '')
  ) {
    throw invalid(`${what} must be base64 bytes${allowEmpty ? '' : ' (not empty)'}`);
  }
  return value;
}

function bytesOrNull(value: unknown, what: string): string | null {
  return value === null ? null : bytes(value, what);
}

function bytesList(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > REDIS_EDIT_MAX_ITEMS) {
    throw invalid(`${what} must be a list of 1 to ${REDIS_EDIT_MAX_ITEMS} values`);
  }
  return value.map(item => bytes(item, what));
}

function matching(value: unknown, shape: RegExp, what: string): string {
  if (typeof value !== 'string' || !shape.test(value)) throw invalid(what);
  return value;
}

/** A score Redis accepts: a finite number or ±inf. */
export function isRedisScore(value: string): boolean {
  if (!SCORE.test(value.trim())) return false;
  return /inf$/i.test(value.trim()) || Number.isFinite(Number(value));
}

function score(value: unknown): string {
  if (typeof value !== 'string' || !isRedisScore(value)) {
    throw invalid('score must be a number or +inf/-inf');
  }
  return value.trim();
}

/** A TTL the editor may set: 1 ms to 100 years. */
export function isRedisTtlMs(value: string): boolean {
  return TTL.test(value) && Number(value) >= 1 && Number(value) <= REDIS_MAX_TTL_MS;
}

function ttl(value: unknown): string {
  if (typeof value !== 'string' || !isRedisTtlMs(value)) {
    throw invalid(`ttlMs must be whole milliseconds from 1 to ${REDIS_MAX_TTL_MS}`);
  }
  return value;
}

function streamFields(value: unknown): { field: string; value: string }[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > REDIS_EDIT_MAX_ITEMS) {
    throw invalid(`fields must be a list of 1 to ${REDIS_EDIT_MAX_ITEMS} field/value pairs`);
  }
  return value.map(pair => {
    if (!isRecord(pair)) throw invalid('a stream field must be an object');
    return { field: bytes(pair.field, 'field'), value: bytes(pair.value, 'value') };
  });
}

function side(value: unknown): 'head' | 'tail' {
  if (value !== 'head' && value !== 'tail') throw invalid("side must be 'head' or 'tail'");
  return value;
}

/** Checks one value edit from the window; anything else is `EINVAL`. */
export function parseValueEdit(value: unknown): RedisValueEdit {
  if (!isRecord(value)) throw invalid('edit must be an object');
  switch (value.kind) {
    case 'string.set':
      return {
        kind: 'string.set',
        value: bytes(value.value, 'value'),
        expected: bytes(value.expected, 'expected')
      };
    case 'hash.set':
      return {
        kind: 'hash.set',
        field: bytes(value.field, 'field'),
        value: bytes(value.value, 'value'),
        expected: bytesOrNull(value.expected, 'expected')
      };
    case 'hash.delete':
      return {
        kind: 'hash.delete',
        field: bytes(value.field, 'field'),
        expected: bytes(value.expected, 'expected')
      };
    case 'hash.rename':
      return {
        kind: 'hash.rename',
        field: bytes(value.field, 'field'),
        newField: bytes(value.newField, 'newField'),
        expected: bytes(value.expected, 'expected')
      };
    case 'list.set':
      return {
        kind: 'list.set',
        index: matching(value.index, INDEX, 'index must be an integer'),
        value: bytes(value.value, 'value'),
        expected: bytes(value.expected, 'expected')
      };
    case 'list.push':
      return {
        kind: 'list.push',
        side: side(value.side),
        values: bytesList(value.values, 'values')
      };
    case 'list.remove':
      return {
        kind: 'list.remove',
        index: matching(value.index, INDEX, 'index must be an integer'),
        expected: bytes(value.expected, 'expected')
      };
    case 'set.add':
      return { kind: 'set.add', members: bytesList(value.members, 'members') };
    case 'set.remove':
      return { kind: 'set.remove', member: bytes(value.member, 'member') };
    case 'zset.set':
      return {
        kind: 'zset.set',
        member: bytes(value.member, 'member'),
        score: score(value.score),
        expected: value.expected === null ? null : score(value.expected)
      };
    case 'zset.remove':
      return {
        kind: 'zset.remove',
        member: bytes(value.member, 'member'),
        expected: score(value.expected)
      };
    case 'stream.add':
      return {
        kind: 'stream.add',
        fields: streamFields(value.fields),
        ...(value.id !== undefined && {
          id: matching(value.id, NEW_STREAM_ID, "id must be '*', '<ms>-*' or '<ms>-<seq>'")
        })
      };
    case 'stream.delete':
      return { kind: 'stream.delete', id: matching(value.id, STREAM_ID, 'id must be a stream id') };
    default:
      throw invalid('edit kind is not one the key browser makes');
  }
}

export function parseNewKeyValue(value: unknown): RedisNewKeyValue {
  if (!isRecord(value)) throw invalid('value must be an object');
  switch (value.type) {
    case 'string':
      return { type: 'string', value: bytes(value.value, 'value') };
    case 'hash':
      return {
        type: 'hash',
        field: bytes(value.field, 'field'),
        value: bytes(value.value, 'value')
      };
    case 'list':
      return { type: 'list', values: bytesList(value.values, 'values') };
    case 'set':
      return { type: 'set', members: bytesList(value.members, 'members') };
    case 'zset':
      return { type: 'zset', member: bytes(value.member, 'member'), score: score(value.score) };
    case 'stream':
      return { type: 'stream', fields: streamFields(value.fields) };
    default:
      throw invalid('type must be string, hash, list, set, zset or stream');
  }
}

export function parseCreateKeyValue(req: Record<string, unknown>) {
  return {
    value: parseNewKeyValue(req.value),
    ...(req.ttlMs !== undefined && { ttlMs: ttl(req.ttlMs) })
  };
}

export function parseTtlMs(value: unknown): string | null {
  return value === null ? null : ttl(value);
}

/** A key the editor writes must not be empty: Redis allows it, but the browser cannot select or name it well. */
export function parseNewKeyName(value: unknown, what = 'newKey'): string {
  return bytes(value, what, { allowEmpty: false });
}

function keyRequest(req: unknown): Record<string, unknown> & RedisKeyRequest {
  if (!isRecord(req)) throw invalid('the request must be an object');
  return { ...req, ...parseKeyRequest(req) };
}

export function parseEditValueRequest(req: unknown): RedisEditValueRequest {
  const r = keyRequest(req);
  return { database: r.database, key: r.key, edit: parseValueEdit(r.edit) };
}

export function parseCreateKeyRequest(req: unknown): RedisCreateKeyRequest {
  const r = keyRequest(req);
  return { database: r.database, key: parseNewKeyName(r.key, 'key'), ...parseCreateKeyValue(r) };
}

export function parseSetTtlRequest(req: unknown): RedisSetTtlRequest {
  const r = keyRequest(req);
  return { database: r.database, key: r.key, ttlMs: parseTtlMs(r.ttlMs) };
}

export function parseRenameKeyRequest(req: unknown): RedisRenameKeyRequest {
  const r = keyRequest(req);
  if (r.overwrite !== undefined && typeof r.overwrite !== 'boolean') {
    throw invalid('overwrite must be true or false');
  }
  const newKey = parseNewKeyName(r.newKey);
  if (newKey === r.key) throw invalid('the new name must differ from the old one');
  return {
    database: r.database,
    key: r.key,
    newKey,
    ...(r.overwrite !== undefined && { overwrite: r.overwrite })
  };
}
