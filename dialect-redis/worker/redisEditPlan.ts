// ──────────────────────────────────────────────
// What each key-browser edit reads and writes, as pure data so every command
// builder and conflict check is unit-tested without a server. `RedisAdapter.edits.ts` runs a plan on a leased client:
// `WATCH key`, the checks, the optional reads, then the writes in `MULTI … EXEC`.
// ──────────────────────────────────────────────

import { randomUUID } from 'node:crypto';
import type { RedisNewKeyValue, RedisValueEdit } from '@ext/dialect-redis/shared/redisEdits';
import { fromBase64Key, replyBytes, replyText } from './redisBytes';

export type RedisArg = string | Buffer;

/** What a check found when it does not hold: the value changed, or a name the edit would take is taken. */
export type RedisCheckFailure = 'conflict' | 'exists';

/** One read under `WATCH` and what its reply must be for the edit to go ahead. */
export interface RedisEditCheck {
  readonly read: readonly RedisArg[];
  readonly holds: (reply: unknown) => boolean;
  /** Default `conflict`. */
  readonly failure?: RedisCheckFailure;
}

export interface RedisEditPlan {
  readonly checks: readonly RedisEditCheck[];
  /** Reads whose replies the writes need (a hash field's TTL); a refusal reads as null. */
  readonly reads?: readonly (readonly RedisArg[])[];
  /** The writes, sent between `MULTI` and `EXEC`. */
  readonly writes: (readReplies: readonly unknown[]) => RedisArg[][];
}

/** The `TYPE` each edit kind needs the key to still have. */
const EDIT_TYPE: Readonly<Record<RedisValueEdit['kind'], string>> = {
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
  'stream.delete': 'stream'
};

const b = fromBase64Key;

function sameBytes(reply: unknown, expected: string): boolean {
  return reply !== null && reply !== undefined && replyBytes(reply).equals(b(expected));
}

/** Scores compare as numbers (`1.50` and `1.5` are one score); `inf` either way round. */
export function sameScore(reply: unknown, expected: string | null): boolean {
  if (reply === null || reply === undefined) return expected === null;
  if (expected === null) return false;
  const parse = (text: string) => {
    const t = text.trim().toLowerCase();
    if (t === 'inf' || t === '+inf') return Infinity;
    if (t === '-inf') return -Infinity;
    return Number(t);
  };
  return parse(replyText(reply)) === parse(expected);
}

function typeIs(key: Buffer, type: string): RedisEditCheck {
  return { read: ['TYPE', key], holds: reply => replyText(reply) === type };
}

/** A value unlikely to be in any list: the element `list.remove` swaps in, then removes by value. */
export function listTombstone(): Buffer {
  return Buffer.from(`__darang_remove__:${randomUUID()}`);
}

/**
 * A hash field's absolute expiry from `HPEXPIRETIME key FIELDS 1 field`: a Unix time in ms, or null when the field has
 * none (`-1`), is gone (`-2`), or the server has no field TTLs (a refusal, before Redis 7.4).
 */
export function fieldExpiryAt(reply: unknown): string | null {
  const first = Array.isArray(reply) ? reply[0] : reply;
  if (first === null || first === undefined) return null;
  const text = replyText(first);
  return /^\d+$/.test(text) && text !== '0' ? text : null;
}

export function planValueEdit(keyBase64: string, edit: RedisValueEdit): RedisEditPlan {
  const key = b(keyBase64);
  const type = typeIs(key, EDIT_TYPE[edit.kind]);
  switch (edit.kind) {
    case 'string.set':
      return {
        checks: [type, { read: ['GET', key], holds: r => sameBytes(r, edit.expected) }],
        writes: () => [['SET', key, b(edit.value), 'KEEPTTL']]
      };
    case 'hash.set':
      return {
        checks: [
          type,
          {
            read: ['HGET', key, b(edit.field)],
            holds: r => (edit.expected === null ? r === null : sameBytes(r, edit.expected)),
            ...(edit.expected === null && { failure: 'exists' as const })
          }
        ],
        writes: () => [['HSET', key, b(edit.field), b(edit.value)]]
      };
    case 'hash.delete':
      return {
        checks: [
          type,
          { read: ['HGET', key, b(edit.field)], holds: r => sameBytes(r, edit.expected) }
        ],
        writes: () => [['HDEL', key, b(edit.field)]]
      };
    case 'hash.rename': {
      const field = b(edit.field);
      const newField = b(edit.newField);
      return {
        checks: [
          type,
          { read: ['HGET', key, field], holds: r => sameBytes(r, edit.expected) },
          { read: ['HEXISTS', key, newField], holds: r => replyText(r) === '0', failure: 'exists' }
        ],
        reads: [['HPEXPIRETIME', key, 'FIELDS', '1', field]],
        writes: ([expiry]) => {
          const at = fieldExpiryAt(expiry);
          return [
            ['HSET', key, newField, b(edit.expected)],
            ['HDEL', key, field],
            ...(at ? [['HPEXPIREAT', key, at, 'FIELDS', '1', newField]] : [])
          ];
        }
      };
    }
    case 'list.set':
      return {
        checks: [
          type,
          { read: ['LINDEX', key, edit.index], holds: r => sameBytes(r, edit.expected) }
        ],
        writes: () => [['LSET', key, edit.index, b(edit.value)]]
      };
    case 'list.push':
      return {
        checks: [type],
        writes: () => [[edit.side === 'head' ? 'LPUSH' : 'RPUSH', key, ...edit.values.map(b)]]
      };
    case 'list.remove': {
      const tombstone = listTombstone();
      return {
        checks: [
          type,
          { read: ['LINDEX', key, edit.index], holds: r => sameBytes(r, edit.expected) }
        ],
        writes: () => [
          ['LSET', key, edit.index, tombstone],
          ['LREM', key, '1', tombstone]
        ]
      };
    }
    case 'set.add':
      return { checks: [type], writes: () => [['SADD', key, ...edit.members.map(b)]] };
    case 'set.remove':
      return {
        checks: [
          type,
          { read: ['SISMEMBER', key, b(edit.member)], holds: r => replyText(r) === '1' }
        ],
        writes: () => [['SREM', key, b(edit.member)]]
      };
    case 'zset.set':
      return {
        checks: [
          type,
          {
            read: ['ZSCORE', key, b(edit.member)],
            holds: r => sameScore(r, edit.expected),
            ...(edit.expected === null && { failure: 'exists' as const })
          }
        ],
        writes: () => [['ZADD', key, edit.score, b(edit.member)]]
      };
    case 'zset.remove':
      return {
        checks: [
          type,
          { read: ['ZSCORE', key, b(edit.member)], holds: r => sameScore(r, edit.expected) }
        ],
        writes: () => [['ZREM', key, b(edit.member)]]
      };
    case 'stream.add':
      return {
        checks: [type],
        writes: () => [
          ['XADD', key, edit.id ?? '*', ...edit.fields.flatMap(f => [b(f.field), b(f.value)])]
        ]
      };
    case 'stream.delete':
      return {
        checks: [
          type,
          {
            read: ['XRANGE', key, edit.id, edit.id, 'COUNT', '1'],
            holds: r => Array.isArray(r) && r.length === 1
          }
        ],
        writes: () => [['XDEL', key, edit.id]]
      };
  }
}

/** The writes that make a new key of each type, with its optional expiry. */
export function newKeyWrites(
  keyBase64: string,
  value: RedisNewKeyValue,
  ttlMs?: string
): RedisArg[][] {
  const key = b(keyBase64);
  const first: RedisArg[] = (() => {
    switch (value.type) {
      case 'string':
        return ['SET', key, b(value.value)];
      case 'hash':
        return ['HSET', key, b(value.field), b(value.value)];
      case 'list':
        return ['RPUSH', key, ...value.values.map(b)];
      case 'set':
        return ['SADD', key, ...value.members.map(b)];
      case 'zset':
        return ['ZADD', key, value.score, b(value.member)];
      case 'stream':
        return ['XADD', key, '*', ...value.fields.flatMap(f => [b(f.field), b(f.value)])];
    }
  })();
  return ttlMs ? [first, ['PEXPIRE', key, ttlMs]] : [first];
}

/** A new key must not exist yet. */
export function planCreateKey(
  keyBase64: string,
  value: RedisNewKeyValue,
  ttlMs?: string
): RedisEditPlan {
  const key = b(keyBase64);
  return {
    checks: [{ read: ['EXISTS', key], holds: r => replyText(r) === '0', failure: 'exists' }],
    writes: () => newKeyWrites(keyBase64, value, ttlMs)
  };
}

/** Command names only, for the D5 guard (it classifies by `command|subcommand`; key bytes play no part). */
export function guardArgs(commands: readonly (readonly RedisArg[])[]): string[][] {
  return commands.map(args => args.map(arg => (typeof arg === 'string' ? arg : '')));
}
