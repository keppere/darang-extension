// ──────────────────────────────────────────────
// The key browser's writes: one save per key (value edits, TTL, new name), new keys and
// delete. Every key, field, member and value is base64 bytes (`RedisBytes.bytes`); scores, indexes and TTLs are text.
// An edit carries what the editor loaded (`expected`), and the worker compares it under `WATCH` before it writes.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { invalidRedisRequest, parseKeyRequest } from './ops';
import type { RedisKeyRequest } from './redisKeys';
import { REDIS_JSON_TYPE, jsonPath, jsonText } from './redisModules';

/** One value edit on an existing key. `expected` is what the editor showed; a different value fails the save. */
export type RedisValueEdit =
  /** The whole string (strings over the 1 MB read limit are read-only). */
  | { kind: 'string.set'; value: string; expected: string }
  /** `expected` null: a new field, which must not exist yet. */
  | { kind: 'hash.set'; field: string; value: string; expected: string | null }
  | { kind: 'hash.delete'; field: string; expected: string }
  /** With the field's new value too. Keeps its TTL (Redis 7.4+); refuses to replace an existing `newField`. */
  | { kind: 'hash.rename'; field: string; newField: string; value: string; expected: string }
  | { kind: 'list.set'; index: string; value: string; expected: string }
  | { kind: 'list.push'; side: 'head' | 'tail'; values: string[] }
  /** Removes the element at `index` (only that one), after checking it still is `expected`. */
  | { kind: 'list.remove'; index: string; expected: string }
  | { kind: 'set.add'; members: string[] }
  | { kind: 'set.remove'; member: string }
  /** `expected` null: a new member, which must not exist yet; otherwise the score the editor showed. */
  | { kind: 'zset.set'; member: string; score: string; expected: string | null }
  | { kind: 'zset.remove'; member: string; expected: string }
  | { kind: 'stream.add'; fields: { field: string; value: string }[] }
  | { kind: 'stream.delete'; id: string }
  /** JSON text at a path of a RedisJSON document; `expected` is what `JSON.GET key path` gave. */
  | { kind: 'json.set'; path: string; value: string; expected: string };

export type RedisValueEditKind = RedisValueEdit['kind'];

/** The `TYPE` a key must have for each edit. */
export const REDIS_EDIT_TYPE: Readonly<Record<RedisValueEditKind, string>> = {
  'string.set': 'string',
  'hash.set': 'hash',
  'hash.delete': 'hash',
  'hash.rename': 'hash',
  'list.set': 'list',
  'list.push': 'list',
  'list.remove': 'list',
  'set.add': 'set',
  'set.remove': 'set',
  'zset.set': 'zset',
  'zset.remove': 'zset',
  'stream.add': 'stream',
  'stream.delete': 'stream',
  'json.set': REDIS_JSON_TYPE
};

/** The entries of a key that an edit is about, so the edits of one save can be told apart. */
export interface RedisEditEntries {
  /** The entry the edit changes, as it was loaded: a field, a member, an index or an id. */
  original?: string;
  /** Whether `original` leaves the key, and its name is free again. */
  isRemoved?: boolean;
  /** Names the edit gives to new entries. */
  taken: string[];
}

export function redisEditEntries(edit: RedisValueEdit): RedisEditEntries {
  switch (edit.kind) {
    case 'hash.set':
      return edit.expected === null ? { taken: [edit.field] } : { original: edit.field, taken: [] };
    case 'hash.delete':
      return { original: edit.field, isRemoved: true, taken: [] };
    case 'hash.rename':
      return { original: edit.field, isRemoved: true, taken: [edit.newField] };
    case 'zset.set':
      return edit.expected === null
        ? { taken: [edit.member] }
        : { original: edit.member, taken: [] };
    case 'set.remove':
    case 'zset.remove':
      return { original: edit.member, isRemoved: true, taken: [] };
    case 'set.add':
      return { taken: edit.members };
    case 'list.set':
    case 'list.remove':
      return { original: edit.index, taken: [] };
    case 'stream.delete':
      return { original: edit.id, isRemoved: true, taken: [] };
    case 'json.set':
      return { original: edit.path, taken: [] };
    case 'string.set':
      return { original: '', taken: [] };
    case 'list.push':
    case 'stream.add':
      return { taken: [] };
  }
}

/**
 * Everything one Save changes about a key, written together or not at all. Every edit is checked against the key as it
 * is before the save. An entry is changed by one edit at most, and a name that one edit frees can be taken by another.
 */
export interface RedisSaveKeyRequest extends RedisKeyRequest {
  /** The key's `TYPE` as the editor loaded it. */
  type: string;
  edits: RedisValueEdit[];
  /** Milliseconds from now; null removes the expiry (`PERSIST`); absent keeps it. */
  ttlMs?: string | null;
  /** The key's new name, which must be free; absent keeps the name. */
  newKey?: string;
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
export const REDIS_KEY_MISSING_MESSAGE = 'This key no longer exists.';

/**
 * The code of a write failure from its message: only the message crosses IPC to the window, so the editors tell a
 * conflict (reload) and a taken name (offer to replace) apart by the worker's own wording.
 */
export function redisEditFailureCode(
  message: string
): 'REDIS_CONFLICT' | 'REDIS_EXISTS' | undefined {
  if (message.includes(REDIS_CONFLICT_MESSAGE)) return 'REDIS_CONFLICT';
  if (message.includes(REDIS_KEY_EXISTS_MESSAGE) || message.includes(REDIS_FIELD_EXISTS_MESSAGE)) {
    return 'REDIS_EXISTS';
  }
  return undefined;
}

/** Most edits one save takes: a page of entries is 200, and a long session of edits stays far below this. */
export const REDIS_SAVE_MAX_EDITS = 5000;
/** Most elements one list push, set add or stream add takes (the editor adds one at a time; a paste may add a few). */
export const REDIS_EDIT_MAX_ITEMS = 1000;
/** A value written from the editor is at most this big (the string reader shows 1 MB; larger values are read-only). */
export const REDIS_EDIT_MAX_VALUE_BASE64 = Math.ceil((1024 * 1024) / 3) * 4;
/** The largest TTL the editor sets: 100 years in ms, far below 2^53. */
export const REDIS_MAX_TTL_MS = 100 * 365 * 24 * 3600 * 1000;

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** From the head only: a save orders its removals by index, which a negative one would break. */
const INDEX = /^(0|[1-9]\d{0,14})$/;
const STREAM_ID = /^\d{1,20}-\d{1,20}$/;
/** Redis parses a score as a double: a finite decimal or exponent number, or `+inf`/`-inf`. */
const SCORE = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[+-]?inf)$/i;
const TTL = /^\d{1,15}$/;
const KEY_TYPE = /^[A-Za-z0-9_-]{1,64}$/;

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
        value: bytes(value.value, 'value'),
        expected: bytes(value.expected, 'expected')
      };
    case 'list.set':
      return {
        kind: 'list.set',
        index: matching(value.index, INDEX, 'index must be a whole number'),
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
        index: matching(value.index, INDEX, 'index must be a whole number'),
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
        fields: streamFields(value.fields)
      };
    case 'stream.delete':
      return { kind: 'stream.delete', id: matching(value.id, STREAM_ID, 'id must be a stream id') };
    case 'json.set':
      return {
        kind: 'json.set',
        path: jsonPath(value.path),
        value: jsonText(value.value, 'value'),
        expected: jsonText(value.expected, 'expected')
      };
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

/** A key the editor writes must not be empty: Redis allows it, but the browser cannot select or name it well. */
function parseNewKeyName(value: unknown, what = 'newKey'): string {
  return bytes(value, what, { allowEmpty: false });
}

function keyRequest(req: unknown): Record<string, unknown> & RedisKeyRequest {
  if (!isRecord(req)) throw invalid('the request must be an object');
  return { ...req, ...parseKeyRequest(req) };
}

export function parseCreateKeyRequest(req: unknown): RedisCreateKeyRequest {
  const r = keyRequest(req);
  return { database: r.database, key: parseNewKeyName(r.key, 'key'), ...parseCreateKeyValue(r) };
}

export function parseSaveKeyRequest(req: unknown): RedisSaveKeyRequest {
  const r = keyRequest(req);
  if (typeof r.type !== 'string' || !KEY_TYPE.test(r.type)) {
    throw invalid('type must be a Redis type name');
  }
  if (!Array.isArray(r.edits) || r.edits.length > REDIS_SAVE_MAX_EDITS) {
    throw invalid(`edits must be a list of at most ${REDIS_SAVE_MAX_EDITS}`);
  }
  const edits = r.edits.map(parseValueEdit);
  if (edits.some(edit => REDIS_EDIT_TYPE[edit.kind] !== r.type)) {
    throw invalid('every edit must be one for the type of the key');
  }
  const entries = edits.map(redisEditEntries);
  const originals = entries.flatMap(entry => entry.original ?? []);
  const taken = entries.flatMap(entry => entry.taken);
  if (new Set(originals).size < originals.length || new Set(taken).size < taken.length) {
    throw invalid('two edits must not be about the same entry');
  }
  if (edits.length === 0 && r.ttlMs === undefined && r.newKey === undefined) {
    throw invalid('there must be something to save');
  }
  const newKey = r.newKey === undefined ? undefined : parseNewKeyName(r.newKey);
  if (newKey === r.key) throw invalid('the new name must differ from the old one');
  return {
    database: r.database,
    key: r.key,
    type: r.type,
    edits,
    ...(r.ttlMs !== undefined && { ttlMs: r.ttlMs === null ? null : ttl(r.ttlMs) }),
    ...(newKey !== undefined && { newKey })
  };
}
