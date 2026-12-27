import { describe, expect, it } from 'vitest';
import {
  REDIS_EDIT_TYPE,
  type RedisSaveKeyRequest,
  type RedisValueEdit
} from '@ext/dialect-redis/shared/redisEdits';
import {
  fieldExpiryAt,
  guardArgs,
  newKeyWrites,
  planCreateKey,
  planKeySave,
  sameScore,
  type RedisArg
} from './redisEditPlan';

const b64 = (text: string) => Buffer.from(text).toString('base64');
const KEY = b64('user:1');
const buf = (text: string) => Buffer.from(text);

/** Args as text, so plans compare readably (keys and values are Buffers in the plan). */
function text(args: readonly RedisArg[]): string[] {
  return args.map(arg => (typeof arg === 'string' ? arg : arg.toString('utf8')));
}

function plan(edit: RedisValueEdit) {
  const p = planKeySave({ key: KEY, type: REDIS_EDIT_TYPE[edit.kind], edits: [edit] });
  return {
    checks: p.checks.map(c => text(c.read)),
    reads: (p.reads ?? []).map(text),
    writes: (replies: unknown[] = []) => p.writes(replies).map(text),
    holds: (i: number, reply: unknown) => p.checks[i].holds(reply),
    failure: (i: number) => p.checks[i].failure ?? 'conflict'
  };
}

describe('planKeySave: the commands of each edit', () => {
  it('string.set compares the whole loaded value and keeps the TTL', () => {
    const p = plan({ kind: 'string.set', value: b64('new'), expected: b64('old') });
    expect(p.checks).toEqual([
      ['EXISTS', 'user:1'],
      ['TYPE', 'user:1'],
      ['GET', 'user:1']
    ]);
    expect(p.writes()).toEqual([['SET', 'user:1', 'new', 'KEEPTTL']]);
  });

  it('hash.set writes the field; a new field must not exist yet', () => {
    const edit = plan({ kind: 'hash.set', field: b64('f'), value: b64('v'), expected: b64('o') });
    expect(edit.checks[2]).toEqual(['HGET', 'user:1', 'f']);
    expect(edit.writes()).toEqual([['HSET', 'user:1', 'f', 'v']]);
    expect(edit.failure(2)).toBe('conflict');

    const add = plan({ kind: 'hash.set', field: b64('f'), value: b64('v'), expected: null });
    expect(add.checks[2]).toEqual(['HEXISTS', 'user:1', 'f']);
    expect(add.holds(2, '0')).toBe(true);
    expect(add.holds(2, '1')).toBe(false);
    expect(add.failure(2)).toBe('exists');
  });

  it('hash.delete checks the field value, then HDEL', () => {
    const p = plan({ kind: 'hash.delete', field: b64('f'), expected: b64('v') });
    expect(p.checks[2]).toEqual(['HGET', 'user:1', 'f']);
    expect(p.writes()).toEqual([['HDEL', 'user:1', 'f']]);
  });

  it('hash.rename moves the value and keeps the field TTL when there is one', () => {
    const p = plan({
      kind: 'hash.rename',
      field: b64('a'),
      newField: b64('b'),
      value: b64('v2'),
      expected: b64('v')
    });
    expect(p.checks).toEqual([
      ['EXISTS', 'user:1'],
      ['TYPE', 'user:1'],
      ['HGET', 'user:1', 'a'],
      ['HEXISTS', 'user:1', 'b']
    ]);
    expect(p.failure(3)).toBe('exists');
    expect(p.holds(3, '0')).toBe(true);
    expect(p.holds(3, '1')).toBe(false);
    expect(p.reads).toEqual([['HPEXPIRETIME', 'user:1', 'FIELDS', '1', 'a']]);
    expect(p.writes([['1800000000000']])).toEqual([
      ['HSET', 'user:1', 'b', 'v2'],
      ['HPEXPIREAT', 'user:1', '1800000000000', 'FIELDS', '1', 'b'],
      ['HDEL', 'user:1', 'a']
    ]);
    // No TTL (-1), or a server without field TTLs (a refusal reads as null): no HPEXPIREAT.
    expect(p.writes([['-1']])).toHaveLength(2);
    expect(p.writes([null])).toHaveLength(2);
  });

  it('list.set checks the element at that index, so a shift by LPUSH fails it', () => {
    const p = plan({ kind: 'list.set', index: '3', value: b64('x'), expected: b64('c') });
    expect(p.checks[2]).toEqual(['LINDEX', 'user:1', '3']);
    expect(p.holds(2, buf('c'))).toBe(true);
    expect(p.holds(2, buf('b'))).toBe(false);
    expect(p.holds(2, null)).toBe(false);
    expect(p.writes()).toEqual([['LSET', 'user:1', '3', 'x']]);
  });

  it('list.push pushes at the head or the tail', () => {
    expect(
      plan({ kind: 'list.push', side: 'head', values: [b64('a'), b64('b')] }).writes()
    ).toEqual([['LPUSH', 'user:1', 'a', 'b']]);
    expect(plan({ kind: 'list.push', side: 'tail', values: [b64('a')] }).writes()).toEqual([
      ['RPUSH', 'user:1', 'a']
    ]);
  });

  it('list.remove removes only that index, through a unique tombstone', () => {
    const p = plan({ kind: 'list.remove', index: '2', expected: b64('dup') });
    const [lset, lrem] = p.writes();
    expect(lset.slice(0, 3)).toEqual(['LSET', 'user:1', '2']);
    expect(lrem.slice(0, 3)).toEqual(['LREM', 'user:1', '1']);
    expect(lset[3]).toBe(lrem[3]);
    expect(lset[3]).toMatch(/^__darang_remove__:[0-9a-f-]{36}$/);
  });

  it('set.add and set.remove', () => {
    expect(plan({ kind: 'set.add', members: [b64('m')] }).writes()).toEqual([
      ['SADD', 'user:1', 'm']
    ]);
    const remove = plan({ kind: 'set.remove', member: b64('m') });
    expect(remove.checks[2]).toEqual(['SISMEMBER', 'user:1', 'm']);
    expect(remove.holds(2, '1')).toBe(true);
    expect(remove.holds(2, '0')).toBe(false);
    expect(remove.writes()).toEqual([['SREM', 'user:1', 'm']]);
  });

  it('zset.set compares the score as a number; a new member must not exist', () => {
    const p = plan({ kind: 'zset.set', member: b64('m'), score: '2', expected: '1.5' });
    expect(p.checks[2]).toEqual(['ZSCORE', 'user:1', 'm']);
    expect(p.holds(2, '1.5')).toBe(true);
    expect(p.holds(2, '1.50')).toBe(true);
    expect(p.holds(2, '1.6')).toBe(false);
    expect(p.holds(2, null)).toBe(false);
    expect(p.writes()).toEqual([['ZADD', 'user:1', '2', 'm']]);

    const add = plan({ kind: 'zset.set', member: b64('m'), score: '2', expected: null });
    expect(add.holds(2, null)).toBe(true);
    expect(add.holds(2, '0')).toBe(false);
    expect(add.failure(2)).toBe('exists');
  });

  it('zset.remove checks the score', () => {
    const p = plan({ kind: 'zset.remove', member: b64('m'), expected: 'inf' });
    expect(p.holds(2, 'inf')).toBe(true);
    expect(p.holds(2, '+inf')).toBe(true);
    expect(p.holds(2, '-inf')).toBe(false);
    expect(p.writes()).toEqual([['ZREM', 'user:1', 'm']]);
  });

  it('stream.add and stream.delete', () => {
    expect(
      plan({ kind: 'stream.add', fields: [{ field: b64('f'), value: b64('v') }] }).writes()
    ).toEqual([['XADD', 'user:1', '*', 'f', 'v']]);
    const del = plan({ kind: 'stream.delete', id: '1-1' });
    expect(del.checks[2]).toEqual(['XRANGE', 'user:1', '1-1', '1-1', 'COUNT', '1']);
    expect(del.holds(2, [['1-1', []]])).toBe(true);
    expect(del.holds(2, [])).toBe(false);
    expect(del.writes()).toEqual([['XDEL', 'user:1', '1-1']]);
  });
});

describe('planKeySave: conflict checks', () => {
  const kinds: [RedisValueEdit, string][] = [
    [{ kind: 'string.set', value: b64('a'), expected: b64('b') }, 'string'],
    [{ kind: 'hash.set', field: b64('f'), value: b64('v'), expected: null }, 'hash'],
    [{ kind: 'list.push', side: 'tail', values: [b64('a')] }, 'list'],
    [{ kind: 'set.add', members: [b64('m')] }, 'set'],
    [{ kind: 'zset.remove', member: b64('m'), expected: '1' }, 'zset'],
    [{ kind: 'stream.delete', id: '1-1' }, 'stream']
  ];

  it.each(kinds)('%o first checks the key still has its type', (edit, type) => {
    const p = planKeySave({ key: KEY, type, edits: [edit] });
    expect(text(p.checks[0].read)).toEqual(['EXISTS', 'user:1']);
    expect(p.checks[0].holds('0')).toBe(false);
    expect(p.checks[0].failure).toBe('missing');
    expect(text(p.checks[1].read)).toEqual(['TYPE', 'user:1']);
    expect(p.checks[1].holds(type)).toBe(true);
    expect(p.checks[1].holds(type === 'hash' ? 'string' : 'hash')).toBe(false);
  });

  it('compares bytes exactly, binary included', () => {
    const value = Buffer.from([0xff, 0x00, 0x41]);
    const p = planKeySave({
      key: KEY,
      type: 'string',
      edits: [{ kind: 'string.set', value: b64('x'), expected: value.toString('base64') }]
    });
    expect(p.checks[2].holds(Buffer.from([0xff, 0x00, 0x41]))).toBe(true);
    expect(p.checks[2].holds(Buffer.from([0xff, 0x00]))).toBe(false);
    expect(p.checks[2].holds(null)).toBe(false);
  });
});

describe('planKeySave: several changes at once', () => {
  const save = (req: Partial<RedisSaveKeyRequest>) =>
    planKeySave({ key: KEY, type: 'list', edits: [], ...req });
  const written = (p: ReturnType<typeof save>) =>
    p.writes([]).map(args => text(args).map(arg => (arg.startsWith('__darang') ? '#' : arg)));

  it('names list elements by their index before anything moves, and removes last', () => {
    const p = save({
      edits: [
        { kind: 'list.push', side: 'head', values: [b64('new')] },
        { kind: 'list.remove', index: '2', expected: b64('c') },
        { kind: 'list.remove', index: '10', expected: b64('k') },
        { kind: 'list.set', index: '11', value: b64('L'), expected: b64('l') }
      ]
    });
    expect(written(p)).toEqual([
      ['LSET', 'user:1', '2', '#'],
      ['LSET', 'user:1', '10', '#'],
      ['LSET', 'user:1', '11', 'L'],
      ['LPUSH', 'user:1', 'new'],
      ['LREM', 'user:1', '1', '#'],
      ['LREM', 'user:1', '1', '#']
    ]);
  });

  it('replaces the only entry without emptying the key, which would drop its expiry', () => {
    const p = save({
      type: 'set',
      edits: [
        { kind: 'set.remove', member: b64('a') },
        { kind: 'set.add', members: [b64('b')] }
      ]
    });
    expect(written(p)).toEqual([
      ['SADD', 'user:1', 'b'],
      ['SREM', 'user:1', 'a']
    ]);
  });

  it('lets hash fields swap names, and one take the name of a deleted one', () => {
    const rename = (field: string, newField: string) => ({
      kind: 'hash.rename' as const,
      field: b64(field),
      newField: b64(newField),
      value: b64(`was ${field}`),
      expected: b64(field)
    });
    const swap = save({ type: 'hash', edits: [rename('a', 'b'), rename('b', 'a')] });
    expect(swap.checks.map(check => text(check.read)[0])).toEqual([
      'EXISTS',
      'TYPE',
      'HGET',
      'HGET'
    ]);
    expect(written(swap)).toEqual([
      ['HSET', 'user:1', 'b', 'was a'],
      ['HSET', 'user:1', 'a', 'was b']
    ]);
    const replace = save({
      type: 'hash',
      edits: [{ kind: 'hash.delete', field: b64('b'), expected: b64('b') }, rename('a', 'b')]
    });
    expect(written(replace)).toEqual([
      ['HSET', 'user:1', 'b', 'was a'],
      ['HDEL', 'user:1', 'a']
    ]);
  });

  it('renames first, writes to the new name, and sets the expiry last', () => {
    const p = save({
      newKey: b64('user:2'),
      ttlMs: '60000',
      edits: [{ kind: 'list.set', index: '0', value: b64('A'), expected: b64('a') }]
    });
    expect(p.watch.map(String)).toEqual(['user:1', 'user:2']);
    // What the save is checked against is the key as it still is.
    expect(p.checks.map(check => text(check.read))).toEqual([
      ['EXISTS', 'user:1'],
      ['TYPE', 'user:1'],
      ['EXISTS', 'user:2'],
      ['LINDEX', 'user:1', '0']
    ]);
    expect(p.checks[2].failure).toBe('nameTaken');
    expect(written(p)).toEqual([
      ['RENAME', 'user:1', 'user:2'],
      ['LSET', 'user:2', '0', 'A'],
      ['PEXPIRE', 'user:2', '60000']
    ]);
  });

  it('keeps the expiry when it is not named, and removes it for null', () => {
    expect(written(save({ newKey: b64('user:2') }))).toEqual([['RENAME', 'user:1', 'user:2']]);
    expect(written(save({ ttlMs: null }))).toEqual([['PERSIST', 'user:1']]);
  });

  it('gives each hash edit the expiry that was read for its own field', () => {
    const p = save({
      type: 'hash',
      edits: [
        { kind: 'hash.delete', field: b64('gone'), expected: b64('0') },
        { kind: 'hash.set', field: b64('a'), value: b64('2'), expected: b64('1') },
        { kind: 'hash.set', field: b64('b'), value: b64('3'), expected: b64('1') }
      ]
    });
    expect(p.reads?.map(text)).toEqual([
      ['HPEXPIRETIME', 'user:1', 'FIELDS', '1', 'a'],
      ['HPEXPIRETIME', 'user:1', 'FIELDS', '1', 'b']
    ]);
    expect(p.writes([['-1'], ['1800000000000']]).map(text)).toEqual([
      ['HSET', 'user:1', 'a', '2'],
      ['HSET', 'user:1', 'b', '3'],
      ['HPEXPIREAT', 'user:1', '1800000000000', 'FIELDS', '1', 'b'],
      ['HDEL', 'user:1', 'gone']
    ]);
  });

  it('writes JSON text at a path, checked against what that path gave', () => {
    const p = save({
      type: 'ReJSON-RL',
      edits: [{ kind: 'json.set', path: '$.a', value: '2', expected: '[1]' }]
    });
    expect(text(p.checks[2].read)).toEqual(['JSON.GET', 'user:1', '$.a']);
    expect(p.checks[2].holds('[1]')).toBe(true);
    expect(p.checks[2].holds(null)).toBe(false);
    expect(written(p)).toEqual([['JSON.SET', 'user:1', '$.a', '2']]);
  });

  it('takes [] as no match at a JSONPath, and as an empty array at a legacy path', () => {
    const holds = (path: string) =>
      save({
        type: 'ReJSON-RL',
        edits: [{ kind: 'json.set', path, value: '[1]', expected: '[]' }]
      }).checks[2].holds('[]');
    expect(holds('$.a')).toBe(false);
    expect(holds('.a')).toBe(true);
  });
});

describe('planCreateKey and newKeyWrites', () => {
  it('requires the name to be free and sets the TTL in the same transaction', () => {
    const p = planCreateKey(KEY, { type: 'string', value: b64('v') }, '60000');
    expect(text(p.checks[0].read)).toEqual(['EXISTS', 'user:1']);
    expect(p.checks[0].holds('0')).toBe(true);
    expect(p.checks[0].holds('1')).toBe(false);
    expect(p.checks[0].failure).toBe('nameTaken');
    expect(p.writes([]).map(text)).toEqual([
      ['SET', 'user:1', 'v'],
      ['PEXPIRE', 'user:1', '60000']
    ]);
  });

  it('builds the first write of each type', () => {
    const w = (value: Parameters<typeof newKeyWrites>[1]) => newKeyWrites(KEY, value).map(text);
    expect(w({ type: 'hash', field: b64('f'), value: b64('v') })).toEqual([
      ['HSET', 'user:1', 'f', 'v']
    ]);
    expect(w({ type: 'list', values: [b64('a'), b64('b')] })).toEqual([
      ['RPUSH', 'user:1', 'a', 'b']
    ]);
    expect(w({ type: 'set', members: [b64('m')] })).toEqual([['SADD', 'user:1', 'm']]);
    expect(w({ type: 'zset', member: b64('m'), score: '-inf' })).toEqual([
      ['ZADD', 'user:1', '-inf', 'm']
    ]);
    expect(w({ type: 'stream', fields: [{ field: b64('f'), value: b64('v') }] })).toEqual([
      ['XADD', 'user:1', '*', 'f', 'v']
    ]);
  });
});

describe('helpers', () => {
  it('sameScore', () => {
    expect(sameScore(null, null)).toBe(true);
    expect(sameScore('1', null)).toBe(false);
    expect(sameScore(null, '1')).toBe(false);
    expect(sameScore('1e2', '100')).toBe(true);
    expect(sameScore('-inf', '-INF')).toBe(true);
  });

  it('fieldExpiryAt reads HPEXPIRETIME replies', () => {
    expect(fieldExpiryAt(['1800000000000'])).toBe('1800000000000');
    expect(fieldExpiryAt(['-1'])).toBeNull();
    expect(fieldExpiryAt(['-2'])).toBeNull();
    expect(fieldExpiryAt(null)).toBeNull();
    expect(fieldExpiryAt([])).toBeNull();
  });

  it('guardArgs keeps command names and blanks key and value bytes', () => {
    expect(guardArgs([['SET', Buffer.from('k'), Buffer.from('v'), 'KEEPTTL']])).toEqual([
      ['SET', '', '', 'KEEPTTL']
    ]);
  });
});
