// ──────────────────────────────────────────────
// What a save of the key browser reads and writes, as pure data so every command
// builder and conflict check is unit-tested without a server. `RedisAdapter.edits.ts` runs a plan on a leased client:
// `WATCH key`, the checks, the optional reads, then the writes in `MULTI … EXEC`.
// ──────────────────────────────────────────────

import { randomUUID } from 'node:crypto';
import {
  redisEditEntries,
  type RedisNewKeyValue,
  type RedisSaveKeyRequest,
  type RedisValueEdit
} from '@ext/dialect-redis/shared/redisEdits';
import { fromBase64Key, replyBytes, replyText } from './redisBytes';

export type RedisArg = string | Buffer;

/** What a check found when it does not hold: the value changed, a name the save would take is taken, or no key. */
export type RedisCheckFailure = 'conflict' | 'exists' | 'nameTaken' | 'missing';

/** One read under `WATCH` and what its reply must be for the edit to go ahead. */
export interface RedisEditCheck {
  readonly read: readonly RedisArg[];
  readonly holds: (reply: unknown) => boolean;
  /** Default `conflict`. */
  readonly failure?: RedisCheckFailure;
}

export interface RedisEditPlan {
  /** Every key the plan depends on: a change to one of them aborts the writes. */
  readonly watch: readonly Buffer[];
  readonly checks: readonly RedisEditCheck[];
  /** Reads whose replies the writes need (a hash field's TTL); a refusal reads as null. */
  readonly reads?: readonly (readonly RedisArg[])[];
  /** The writes, sent between `MULTI` and `EXEC`. */
  readonly writes: (readReplies: readonly unknown[]) => RedisArg[][];
}

const b = fromBase64Key;

const isZero = (reply: unknown) => replyText(reply) === '0';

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

interface EditPlan {
  readonly check?: RedisEditCheck | readonly RedisEditCheck[];
  readonly reads?: readonly (readonly RedisArg[])[];
  readonly writes?: (readReplies: readonly unknown[]) => RedisArg[][];
  /** Written after every edit's `writes`, so a key whose entries are all replaced never becomes empty: Redis would delete it, and its expiry with it. */
  readonly removal?: readonly RedisArg[][];
}

/** Sets a hash field without losing its own expiry, which `HSET` drops. */
function writeField(
  target: Buffer,
  field: Buffer,
  value: Buffer,
  expiry: string | null
): RedisArg[][] {
  return [
    ['HSET', target, field, value],
    ...(expiry ? [['HPEXPIREAT', target, expiry, 'FIELDS', '1', field]] : [])
  ];
}

/**
 * One edit: checked against `key`, written to `target`, which is the same key unless the save renames it. The caller
 * checks the key's type.
 */
function planEdit(key: Buffer, target: Buffer, edit: RedisValueEdit): EditPlan {
  switch (edit.kind) {
    case 'string.set':
      return {
        check: { read: ['GET', key], holds: r => sameBytes(r, edit.expected) },
        writes: () => [['SET', target, b(edit.value), 'KEEPTTL']]
      };
    case 'hash.set': {
      const field = b(edit.field);
      const { expected } = edit;
      if (expected === null) {
        return {
          check: { read: ['HEXISTS', key, field], holds: isZero, failure: 'exists' },
          writes: () => writeField(target, field, b(edit.value), null)
        };
      }
      return {
        check: { read: ['HGET', key, field], holds: r => sameBytes(r, expected) },
        reads: [['HPEXPIRETIME', key, 'FIELDS', '1', field]],
        writes: ([expiry]) => writeField(target, field, b(edit.value), fieldExpiryAt(expiry))
      };
    }
    case 'hash.delete':
      return {
        check: { read: ['HGET', key, b(edit.field)], holds: r => sameBytes(r, edit.expected) },
        removal: [['HDEL', target, b(edit.field)]]
      };
    case 'hash.rename': {
      const field = b(edit.field);
      const newField = b(edit.newField);
      return {
        check: [
          { read: ['HGET', key, field], holds: r => sameBytes(r, edit.expected) },
          { read: ['HEXISTS', key, newField], holds: isZero, failure: 'exists' }
        ],
        reads: [['HPEXPIRETIME', key, 'FIELDS', '1', field]],
        writes: ([expiry]) => writeField(target, newField, b(edit.value), fieldExpiryAt(expiry)),
        removal: [['HDEL', target, field]]
      };
    }
    case 'list.set':
      return {
        check: { read: ['LINDEX', key, edit.index], holds: r => sameBytes(r, edit.expected) },
        writes: () => [['LSET', target, edit.index, b(edit.value)]]
      };
    case 'list.push':
      return {
        writes: () => [[edit.side === 'head' ? 'LPUSH' : 'RPUSH', target, ...edit.values.map(b)]]
      };
    case 'list.remove': {
      const tombstone = listTombstone();
      return {
        check: { read: ['LINDEX', key, edit.index], holds: r => sameBytes(r, edit.expected) },
        writes: () => [['LSET', target, edit.index, tombstone]],
        removal: [['LREM', target, '1', tombstone]]
      };
    }
    case 'set.add':
      return { writes: () => [['SADD', target, ...edit.members.map(b)]] };
    case 'set.remove':
      return {
        check: { read: ['SISMEMBER', key, b(edit.member)], holds: r => replyText(r) === '1' },
        removal: [['SREM', target, b(edit.member)]]
      };
    case 'zset.set':
      return {
        check: {
          read: ['ZSCORE', key, b(edit.member)],
          holds: r => sameScore(r, edit.expected),
          ...(edit.expected === null && { failure: 'exists' as const })
        },
        writes: () => [['ZADD', target, edit.score, b(edit.member)]]
      };
    case 'zset.remove':
      return {
        check: { read: ['ZSCORE', key, b(edit.member)], holds: r => sameScore(r, edit.expected) },
        removal: [['ZREM', target, b(edit.member)]]
      };
    case 'stream.add':
      return {
        writes: () => [['XADD', target, '*', ...edit.fields.flatMap(f => [b(f.field), b(f.value)])]]
      };
    case 'stream.delete':
      return {
        check: {
          read: ['XRANGE', key, edit.id, edit.id, 'COUNT', '1'],
          holds: r => Array.isArray(r) && r.length === 1
        },
        removal: [['XDEL', target, edit.id]]
      };
    case 'json.set':
      return {
        check: {
          read: ['JSON.GET', key, edit.path],
          // `[]` is a JSONPath that matches nothing, which `JSON.SET` may refuse once other writes are made.
          holds: r =>
            r !== null &&
            replyText(r) === edit.expected &&
            !(edit.path.startsWith('$') && edit.expected === '[]')
        },
        writes: () => [['JSON.SET', target, edit.path, edit.value]]
      };
  }
}

/**
 * One save of a key. Every check runs before the first write. A rename goes first and the edits go to the new name: edits
 * that empty the key delete it, and a rename after them would then fail with the edits already made. List pushes come
 * after the edits that name an index. The expiry goes last, since it counts from now.
 */
export function planKeySave(req: Omit<RedisSaveKeyRequest, 'database'>): RedisEditPlan {
  const key = b(req.key);
  const target = req.newKey === undefined ? key : b(req.newKey);
  const isRenamed = req.newKey !== undefined;
  const entries = req.edits.map(redisEditEntries);
  const freed = new Set(entries.flatMap(entry => (entry.isRemoved ? (entry.original ?? []) : [])));
  const taken = new Set(entries.flatMap(entry => entry.taken));
  const isPush = (edit: RedisValueEdit) => edit.kind === 'list.push';
  const edits = [...req.edits.filter(edit => !isPush(edit)), ...req.edits.filter(isPush)];
  const plans = edits.map((edit): EditPlan => {
    const { check, removal, ...plan } = planEdit(key, target, edit);
    const { original, taken: names } = redisEditEntries(edit);
    // Fields or members that swap names: the name is only taken by an entry that leaves in this same save, and an entry
    // whose name another one takes is overwritten, not removed.
    const isNameFreed = names.some(name => freed.has(name));
    const isOverwritten = original !== undefined && taken.has(original);
    return {
      ...plan,
      check: [check ?? []].flat().filter(c => !(c.failure === 'exists' && isNameFreed)),
      ...(!isOverwritten && { removal })
    };
  });
  return {
    watch: isRenamed ? [key, target] : [key],
    checks: [
      { read: ['EXISTS', key], holds: r => !isZero(r), failure: 'missing' },
      { read: ['TYPE', key], holds: r => replyText(r) === req.type },
      ...(isRenamed
        ? [{ read: ['EXISTS', target], holds: isZero, failure: 'nameTaken' as const }]
        : []),
      ...plans.flatMap(plan => plan.check ?? [])
    ],
    reads: plans.flatMap(plan => plan.reads ?? []),
    writes: replies => {
      let next = 0;
      const editWrites = plans.flatMap(plan => {
        const count = plan.reads?.length ?? 0;
        next += count;
        return plan.writes?.(replies.slice(next - count, next)) ?? [];
      });
      return [
        // `RENAME`, not `RENAMENX`: that one would leave the edits to go to somebody else's key. The name was checked under
        // `WATCH`, so a key made there meanwhile aborts the whole save.
        ...(isRenamed ? [['RENAME', key, target]] : []),
        ...editWrites,
        ...plans.flatMap(plan => plan.removal ?? []),
        ...expiryWrites(target, req.ttlMs)
      ];
    }
  };
}

function expiryWrites(target: Buffer, ttlMs: string | null | undefined): RedisArg[][] {
  if (ttlMs === undefined) return [];
  return [ttlMs === null ? ['PERSIST', target] : ['PEXPIRE', target, ttlMs]];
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
    watch: [key],
    checks: [{ read: ['EXISTS', key], holds: isZero, failure: 'nameTaken' }],
    writes: () => newKeyWrites(keyBase64, value, ttlMs)
  };
}

/** Command names only, for the D5 guard (it classifies by `command|subcommand`; key bytes play no part). */
export function guardArgs(commands: readonly (readonly RedisArg[])[]): string[][] {
  return commands.map(args => args.map(arg => (typeof arg === 'string' ? arg : '')));
}
