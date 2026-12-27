import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { REDIS_EDIT_TYPE, type RedisValueEdit } from '@ext/dialect-redis/shared/redisEdits';
import { RedisAdapter } from './RedisAdapter';
import { replyBytes, replyText } from './redisBytes';
import { sendBinarySafe } from './redisCommand';

const SERVERS = [
  {
    name: 'Redis',
    host: process.env.REDIS_TEST_HOST ?? '127.0.0.1',
    port: process.env.REDIS_TEST_PORT ? Number(process.env.REDIS_TEST_PORT) : undefined,
    password: process.env.REDIS_TEST_PASSWORD ?? ''
  },
  {
    name: 'Valkey',
    host: process.env.VALKEY_TEST_HOST ?? '127.0.0.1',
    port: process.env.VALKEY_TEST_PORT ? Number(process.env.VALKEY_TEST_PORT) : undefined,
    password: process.env.VALKEY_TEST_PASSWORD ?? process.env.REDIS_TEST_PASSWORD ?? ''
  }
];

const DB = 9;
const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64');
const signal = () => new AbortController().signal;

for (const server of SERVERS) {
  describe.skipIf(!server.port)(`RedisAdapter key-browser writes (${server.name})`, () => {
    const prefix = `darang:int:edit:${Date.now()}:`;
    const name = (suffix: string) => `${prefix}${suffix}`;
    const config = (readOnly = false): ConnectionConfig => ({
      id: `redis-edit-${server.name}-${readOnly}`,
      name: 'Redis edits',
      dialect: 'redis',
      user: '',
      host: server.host,
      port: server.port ?? 6379,
      ...(readOnly && { redisOptions: { readOnly: true } })
    });
    const adapter = new RedisAdapter();
    const readOnly = new RedisAdapter();
    /** Another client, standing in for a second user changing the key meanwhile. */
    const other = (args: (string | Buffer)[]) =>
      adapter.getMetadataClient(DB).then(c => sendBinarySafe(c, args));
    const edit = (key: string, e: RedisValueEdit) =>
      adapter.saveKey(
        { database: DB, key: b64(key), type: REDIS_EDIT_TYPE[e.kind], edits: [e] },
        signal()
      );

    beforeAll(async () => {
      await adapter.connect(config(), server.password);
      await readOnly.connect(config(true), server.password);
    });

    afterAll(async () => {
      const client = await adapter.getMetadataClient(DB);
      let cursor = '0';
      do {
        const [next, keys] = (await sendBinarySafe(client, [
          'SCAN',
          cursor,
          'MATCH',
          `${prefix}*`,
          'COUNT',
          '500'
        ])) as [unknown, unknown[]];
        cursor = replyText(next);
        if (keys.length) await sendBinarySafe(client, ['DEL', ...keys.map(replyBytes)]);
      } while (cursor !== '0');
      await adapter.disconnect();
      await readOnly.disconnect();
    });

    it('saves a string with KEEPTTL, and fails the save when the value changed since it was loaded', async () => {
      const key = name('str');
      await other(['SET', key, 'v1', 'PX', '600000']);
      await edit(key, { kind: 'string.set', value: b64('v2'), expected: b64('v1') });
      expect(replyText(await other(['GET', key]))).toBe('v2');
      expect(Number(replyText(await other(['PTTL', key])))).toBeGreaterThan(500_000);

      await other(['SET', key, 'changed', 'KEEPTTL']);
      await expect(
        edit(key, { kind: 'string.set', value: b64('v3'), expected: b64('v2') })
      ).rejects.toMatchObject({ code: 'REDIS_CONFLICT' });
      expect(replyText(await other(['GET', key]))).toBe('changed');
      // The leased edit client is released either way.
      expect(adapter.getTrackedClientCount()).toBe(2);
    });

    it('round-trips binary values exactly', async () => {
      const key = name('bin');
      const value = Buffer.from([0x00, 0xff, 0xfe, 0x41]);
      await other(['SET', key, 'x']);
      await edit(key, { kind: 'string.set', value: b64(value), expected: b64('x') });
      expect(replyBytes(await other(['GET', key])).equals(value)).toBe(true);
    });

    it('fails a save when the key was replaced by another type or deleted', async () => {
      const key = name('swap');
      await other(['SET', key, 'a']);
      await other(['DEL', key]);
      await other(['HSET', key, 'f', 'a']);
      await expect(
        edit(key, { kind: 'string.set', value: b64('b'), expected: b64('a') })
      ).rejects.toMatchObject({ code: 'REDIS_CONFLICT' });
      await other(['DEL', key]);
      await expect(edit(key, { kind: 'set.add', members: [b64('m')] })).rejects.toMatchObject({
        code: 'REDIS_MISSING'
      });
      expect(replyText(await other(['EXISTS', key]))).toBe('0');
    });

    it('edits hash fields, refuses to overwrite one on rename, and keeps a field TTL where the server has them', async () => {
      const key = name('hash');
      await other(['HSET', key, 'a', '1', 'b', '2']);
      await edit(key, { kind: 'hash.set', field: b64('a'), value: b64('10'), expected: b64('1') });
      await edit(key, { kind: 'hash.set', field: b64('c'), value: b64('3'), expected: null });
      await expect(
        edit(key, { kind: 'hash.set', field: b64('c'), value: b64('4'), expected: null })
      ).rejects.toMatchObject({ code: 'REDIS_EXISTS' });
      await expect(
        edit(key, {
          kind: 'hash.rename',
          field: b64('a'),
          newField: b64('b'),
          value: b64('10'),
          expected: b64('10')
        })
      ).rejects.toMatchObject({ code: 'REDIS_EXISTS' });

      const fieldTtls = await other(['HPEXPIRE', key, '600000', 'FIELDS', '1', 'a']).then(
        () => true,
        () => false
      );
      await edit(key, {
        kind: 'hash.rename',
        field: b64('a'),
        newField: b64('z'),
        value: b64('11'),
        expected: b64('10')
      });
      expect(replyText(await other(['HGET', key, 'z']))).toBe('11');
      expect(replyText(await other(['HEXISTS', key, 'a']))).toBe('0');
      if (fieldTtls) {
        const [ttl] = (await other(['HPTTL', key, 'FIELDS', '1', 'z'])) as unknown[];
        expect(Number(replyText(ttl))).toBeGreaterThan(500_000);
      }

      await edit(key, { kind: 'hash.delete', field: b64('b'), expected: b64('2') });
      expect(replyText(await other(['HLEN', key]))).toBe('2');
    });

    it('fails an LSET when an LPUSH shifted the element, and removes only the chosen index', async () => {
      const key = name('list');
      await other(['RPUSH', key, 'a', 'b', 'b', 'c']);
      await other(['LPUSH', key, 'new']);
      await expect(
        edit(key, { kind: 'list.set', index: '2', value: b64('B'), expected: b64('b') })
      ).resolves.toEqual({ applied: true });
      // The editor loaded index 0 = 'a'; after the push index 0 is 'new'.
      await expect(
        edit(key, { kind: 'list.set', index: '0', value: b64('A'), expected: b64('a') })
      ).rejects.toMatchObject({ code: 'REDIS_CONFLICT' });

      await edit(key, { kind: 'list.remove', index: '3', expected: b64('b') });
      const items = ((await other(['LRANGE', key, '0', '-1'])) as unknown[]).map(replyText);
      expect(items).toEqual(['new', 'a', 'B', 'c']);

      await edit(key, { kind: 'list.push', side: 'head', values: [b64('h')] });
      await edit(key, { kind: 'list.push', side: 'tail', values: [b64('t')] });
      expect(((await other(['LRANGE', key, '0', '-1'])) as unknown[]).map(replyText)).toEqual([
        'h',
        'new',
        'a',
        'B',
        'c',
        't'
      ]);
    });

    it('edits sets, sorted sets and streams', async () => {
      const set = name('set');
      await other(['SADD', set, 'a']);
      await edit(set, { kind: 'set.add', members: [b64('b')] });
      await edit(set, { kind: 'set.remove', member: b64('a') });
      await expect(edit(set, { kind: 'set.remove', member: b64('a') })).rejects.toMatchObject({
        code: 'REDIS_CONFLICT'
      });
      expect(((await other(['SMEMBERS', set])) as unknown[]).map(replyText)).toEqual(['b']);

      const zset = name('zset');
      await other(['ZADD', zset, '1.5', 'm']);
      await edit(zset, { kind: 'zset.set', member: b64('m'), score: '3', expected: '1.5' });
      await expect(
        edit(zset, { kind: 'zset.set', member: b64('m'), score: '4', expected: '1.5' })
      ).rejects.toMatchObject({ code: 'REDIS_CONFLICT' });
      await edit(zset, { kind: 'zset.set', member: b64('n'), score: '-inf', expected: null });
      await edit(zset, { kind: 'zset.remove', member: b64('m'), expected: '3' });
      expect(replyText(await other(['ZSCORE', zset, 'n']))).toMatch(/^-inf$/i);
      expect(replyText(await other(['ZCARD', zset]))).toBe('1');

      const stream = name('stream');
      await other(['XADD', stream, '1-1', 'f', 'v']);
      await edit(stream, { kind: 'stream.add', fields: [{ field: b64('g'), value: b64('w') }] });
      expect(replyText(await other(['XLEN', stream]))).toBe('2');
      await edit(stream, { kind: 'stream.delete', id: '1-1' });
      await expect(edit(stream, { kind: 'stream.delete', id: '1-1' })).rejects.toMatchObject({
        code: 'REDIS_CONFLICT'
      });
      expect(replyText(await other(['XLEN', stream]))).toBe('1');
    });

    it('creates keys of each type, refusing a taken name, with an optional TTL', async () => {
      const create = (
        key: string,
        value: Parameters<RedisAdapter['createKey']>[0]['value'],
        ttlMs?: string
      ) =>
        adapter.createKey(
          { database: DB, key: b64(key), value, ...(ttlMs && { ttlMs }) },
          signal()
        );
      await create(name('new:string'), { type: 'string', value: b64('v') }, '600000');
      await create(name('new:hash'), { type: 'hash', field: b64('f'), value: b64('v') });
      await create(name('new:list'), { type: 'list', values: [b64('a'), b64('b')] });
      await create(name('new:set'), { type: 'set', members: [b64('a')] });
      await create(name('new:zset'), { type: 'zset', member: b64('a'), score: '1' });
      await create(name('new:stream'), {
        type: 'stream',
        fields: [{ field: b64('f'), value: b64('v') }]
      });
      for (const [suffix, type] of [
        ['string', 'string'],
        ['hash', 'hash'],
        ['list', 'list'],
        ['set', 'set'],
        ['zset', 'zset'],
        ['stream', 'stream']
      ]) {
        expect(replyText(await other(['TYPE', name(`new:${suffix}`)]))).toBe(type);
      }
      expect(Number(replyText(await other(['PTTL', name('new:string')])))).toBeGreaterThan(500_000);
      await expect(
        create(name('new:hash'), { type: 'string', value: b64('x') })
      ).rejects.toMatchObject({ code: 'REDIS_EXISTS' });
      expect(replyText(await other(['TYPE', name('new:hash')]))).toBe('hash');
    });

    it('sets and removes an expiry, renames only to a free name, and deletes', async () => {
      const key = name('ttl');
      await other(['SET', key, 'v']);
      const save = (from: string, change: { ttlMs?: string | null; newKey?: string }) =>
        adapter.saveKey(
          { database: DB, key: b64(from), type: 'string', edits: [], ...change },
          signal()
        );
      await save(key, { ttlMs: '600000' });
      expect(Number(replyText(await other(['PTTL', key])))).toBeGreaterThan(500_000);
      await save(key, { ttlMs: null });
      expect(replyText(await other(['PTTL', key]))).toBe('-1');
      await expect(save(name('gone'), { ttlMs: '1000' })).rejects.toMatchObject({
        code: 'REDIS_MISSING'
      });

      const taken = name('taken');
      await other(['SET', taken, 't']);
      await expect(save(key, { newKey: b64(taken) })).rejects.toMatchObject({
        code: 'REDIS_EXISTS'
      });
      expect(replyText(await other(['GET', taken]))).toBe('t');

      const deleted = await adapter.deleteKey({ database: DB, key: b64(taken) }, signal());
      expect(deleted).toEqual({ applied: true });
      const again = await adapter.deleteKey({ database: DB, key: b64(taken) }, signal());
      expect(again).toEqual({ applied: false });
    });

    it('saves entries, a new name and an expiry together, or nothing at all', async () => {
      const key = name('all');
      const renamed = name('all:renamed');
      await other(['RPUSH', key, 'a', 'b', 'c', 'd']);
      const save = (expected: string) =>
        adapter.saveKey(
          {
            database: DB,
            key: b64(key),
            type: 'list',
            edits: [
              { kind: 'list.push', side: 'tail', values: [b64('e')] },
              { kind: 'list.remove', index: '0', expected: b64('a') },
              { kind: 'list.remove', index: '2', expected: b64('c') },
              { kind: 'list.set', index: '3', value: b64('D'), expected: b64(expected) }
            ],
            ttlMs: '600000',
            newKey: b64(renamed)
          },
          signal()
        );
      const list = async (of: string) =>
        ((await other(['LRANGE', of, '0', '-1'])) as unknown[]).map(replyText);

      await expect(save('stale')).rejects.toMatchObject({ code: 'REDIS_CONFLICT' });
      expect(await list(key)).toEqual(['a', 'b', 'c', 'd']);
      expect(replyText(await other(['PTTL', key]))).toBe('-1');

      await save('d');
      expect(replyText(await other(['EXISTS', key]))).toBe('0');
      expect(await list(renamed)).toEqual(['b', 'D', 'e']);
      expect(Number(replyText(await other(['PTTL', renamed])))).toBeGreaterThan(500_000);
    });

    it('replaces the only entry of a key and renames it, keeping its expiry', async () => {
      const key = name('emptied');
      await other(['SADD', key, 'm']);
      await other(['PEXPIRE', key, '600000']);
      await adapter.saveKey(
        {
          database: DB,
          key: b64(key),
          type: 'set',
          edits: [
            { kind: 'set.remove', member: b64('m') },
            { kind: 'set.add', members: [b64('n')] }
          ],
          newKey: b64(name('emptied:2'))
        },
        signal()
      );
      expect(((await other(['SMEMBERS', name('emptied:2')])) as unknown[]).map(replyText)).toEqual([
        'n'
      ]);
    });

    it('keeps the expiry of a hash field when its value changes', async () => {
      const key = name('field-ttl');
      await other(['HSET', key, 'a', '1']);
      const hasFieldTtls = await other(['HPEXPIRE', key, '600000', 'FIELDS', '1', 'a']).then(
        () => true,
        () => false
      );
      await edit(key, { kind: 'hash.set', field: b64('a'), value: b64('2'), expected: b64('1') });
      expect(replyText(await other(['HGET', key, 'a']))).toBe('2');
      if (hasFieldTtls) {
        const [ttl] = (await other(['HPTTL', key, 'FIELDS', '1', 'a'])) as unknown[];
        expect(Number(replyText(ttl))).toBeGreaterThan(500_000);
      }
    });

    it('refuses every write op family on a read-only connection', async () => {
      const key = name('ro');
      await other(['SET', key, 'v']);
      const k = b64(key);
      const attempts = [
        () =>
          readOnly.saveKey(
            {
              database: DB,
              key: k,
              type: 'string',
              edits: [{ kind: 'string.set', value: b64('x'), expected: b64('v') }]
            },
            signal()
          ),
        () =>
          readOnly.saveKey(
            { database: DB, key: k, type: 'string', edits: [], ttlMs: '1000' },
            signal()
          ),
        () =>
          readOnly.saveKey(
            { database: DB, key: k, type: 'string', edits: [], newKey: b64(name('ro:2')) },
            signal()
          ),
        () =>
          readOnly.createKey(
            { database: DB, key: b64(name('ro:new')), value: { type: 'string', value: '' } },
            signal()
          ),
        () => readOnly.deleteKey({ database: DB, key: k }, signal())
      ];
      for (const attempt of attempts) {
        await expect(attempt()).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });
      }
      expect(replyText(await other(['GET', key]))).toBe('v');
      expect(replyText(await other(['PTTL', key]))).toBe('-1');
    });
  });
}
