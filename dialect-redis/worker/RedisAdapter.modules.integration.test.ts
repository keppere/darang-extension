// RedisJSON and Search (R11 #487) against real servers: Redis 8 has both in full; Valkey's bundle has JSON and a
// reduced Search (vector indexes, KNN queries, no FT.AGGREGATE). Every part runs only where its command exists, as the
// UI does (decision Q6). Point REDIS_MODULES_TEST_PORT at Redis 8 and VALKEY_MODULES_TEST_PORT at valkey-bundle.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorCode } from '@shared/utils/errors';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { RedisModuleFeatures } from '@ext/dialect-redis/shared/redisModules';
import { RedisAdapter } from './RedisAdapter';
import { replyText } from './redisBytes';
import { sendBinarySafe } from './redisCommand';

const SERVERS = [
  {
    name: 'Redis 8',
    host: process.env.REDIS_MODULES_TEST_HOST ?? '127.0.0.1',
    port: process.env.REDIS_MODULES_TEST_PORT
      ? Number(process.env.REDIS_MODULES_TEST_PORT)
      : undefined,
    password: process.env.REDIS_MODULES_TEST_PASSWORD ?? ''
  },
  {
    name: 'Valkey bundle',
    host: process.env.VALKEY_MODULES_TEST_HOST ?? '127.0.0.1',
    port: process.env.VALKEY_MODULES_TEST_PORT
      ? Number(process.env.VALKEY_MODULES_TEST_PORT)
      : undefined,
    password: process.env.VALKEY_MODULES_TEST_PASSWORD ?? ''
  }
];

const DB = 0;
const b64 = (value: string) => Buffer.from(value).toString('base64');
const signal = () => new AbortController().signal;
/** Two float32 values whose bytes are ASCII, so the vector can be typed as a string. */
const VECTOR_A = 'AAAAAAAA';
const VECTOR_B = 'BBBBBBBB';

for (const server of SERVERS) {
  describe.skipIf(!server.port)(`RedisAdapter modules (${server.name})`, () => {
    const prefix = `darang:int:mod:${Date.now()}:`;
    const index = `darang-int-${Date.now()}`;
    const name = (suffix: string) => `${prefix}${suffix}`;
    const config = (readOnly = false): ConnectionConfig => ({
      id: `redis-modules-${server.name}-${readOnly}`,
      name: 'Redis modules',
      dialect: 'redis',
      user: '',
      host: server.host,
      port: server.port ?? 6379,
      ...(readOnly && { redisOptions: { readOnly: true } })
    });
    const adapter = new RedisAdapter();
    const readOnly = new RedisAdapter();
    let features: RedisModuleFeatures;
    let vectorOnly = false;
    const raw = (args: string[]) =>
      adapter.getMetadataClient(DB).then(c => sendBinarySafe(c, args));
    const console = (command: string) =>
      adapter.query(command, undefined, `db${DB}`, undefined, undefined, 'redis', undefined, {
        sessionKey: `modules-${server.name}`
      });

    beforeAll(async () => {
      await adapter.connect(config(), server.password);
      await readOnly.connect(config(true), server.password);
      features = await adapter.moduleFeatures(signal());
      if (features.searchList) {
        // Redis 8 indexes text; Valkey's Search needs a vector attribute and answers only KNN queries.
        try {
          await raw([
            'FT.CREATE',
            index,
            'ON',
            'HASH',
            'PREFIX',
            '1',
            name('doc:'),
            'SCHEMA',
            'name',
            'TEXT',
            'age',
            'NUMERIC'
          ]);
        } catch {
          vectorOnly = true;
          await raw([
            'FT.CREATE',
            index,
            'ON',
            'HASH',
            'PREFIX',
            '1',
            name('doc:'),
            'SCHEMA',
            'vec',
            'VECTOR',
            'HNSW',
            '6',
            'TYPE',
            'FLOAT32',
            'DIM',
            '2',
            'DISTANCE_METRIC',
            'L2',
            'age',
            'NUMERIC'
          ]);
        }
        await raw(['HSET', name('doc:1'), 'name', 'Ann', 'age', '30', 'vec', VECTOR_A]);
        await raw(['HSET', name('doc:2'), 'name', 'Bob', 'age', '40', 'vec', VECTOR_B]);
        const until = Date.now() + 5_000;
        while ((await adapter.searchIndexInfo({ database: 0, index }, signal())).numDocs !== '2') {
          if (Date.now() > until) throw new Error('the index did not take both documents');
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }
    });

    afterAll(async () => {
      if (features?.searchList) await raw(['FT.DROPINDEX', index]).catch(() => undefined);
      const keys = (await raw(['KEYS', `${prefix}*`])) as unknown[];
      if (keys.length) await raw(['DEL', ...keys.map(replyText)]);
      await adapter.disconnect();
      await readOnly.disconnect();
    });

    it('reads which module commands the server has', () => {
      expect(features.jsonGet && features.jsonSet && features.jsonDel).toBe(true);
      expect(features.searchList && features.searchInfo && features.search).toBe(true);
      expect(features.aggregate).toBe(server.name === 'Redis 8');
    });

    it('reads, edits and deletes a JSON path, refusing a stale save', async () => {
      const key = name('json');
      await raw(['JSON.SET', key, '$', '{"name":"Ann","tags":["a","b"],"n":1}']);
      const read = (path: string) =>
        adapter.jsonGet({ database: DB, key: b64(key), path }, signal());

      const whole = await read('$');
      expect(JSON.parse(whole!.json)).toEqual([{ name: 'Ann', tags: ['a', 'b'], n: 1 }]);
      const name1 = await read('$.name');
      expect(name1!.json).toBe('["Ann"]');

      await adapter.jsonSet(
        { database: DB, key: b64(key), path: '$.name', value: '"Bea"', expected: name1!.json },
        signal()
      );
      expect((await read('$.name'))!.json).toBe('["Bea"]');

      // Saved against what it loaded before: the value changed since, so the save is refused.
      await expect(
        adapter.jsonSet(
          { database: DB, key: b64(key), path: '$.name', value: '"Cy"', expected: name1!.json },
          signal()
        )
      ).rejects.toSatisfy(err => errorCode(err) === 'REDIS_CONFLICT');
      expect((await read('$.name'))!.json).toBe('["Bea"]');

      await adapter.jsonDel(
        { database: DB, key: b64(key), path: '$.tags', expected: (await read('$.tags'))!.json },
        signal()
      );
      expect((await read('$.tags'))!.json).toBe('[]');
      expect(
        await adapter.jsonGet({ database: DB, key: b64(name('none')), path: '$' }, signal())
      ).toBeNull();

      await adapter.jsonDel(
        { database: DB, key: b64(key), path: '$', expected: (await read('$'))!.json },
        signal()
      );
      expect(replyText(await raw(['EXISTS', key]))).toBe('0');
    });

    it('refuses a document over the editor limit but reads a narrow path of it', async () => {
      const key = name('json-big');
      await raw(['JSON.SET', key, '$', JSON.stringify({ small: 1, big: 'x'.repeat(4_300_000) })]);
      await expect(
        adapter.jsonGet({ database: DB, key: b64(key), path: '$' }, signal())
      ).rejects.toSatisfy(err => errorCode(err) === 'REDIS_TOO_LARGE');
      expect(
        (await adapter.jsonGet({ database: DB, key: b64(key), path: '$.small' }, signal()))!.json
      ).toBe('[1]');
    });

    it('refuses a JSON save on a read-only connection and on a key that is no longer JSON', async () => {
      const key = name('json-ro');
      await raw(['JSON.SET', key, '$', '{"a":1}']);
      const expected = '[1]';
      await expect(
        readOnly.jsonSet(
          { database: DB, key: b64(key), path: '$.a', value: '2', expected },
          signal()
        )
      ).rejects.toThrow();
      await raw(['DEL', key]);
      await raw(['SET', key, 'plain']);
      await expect(
        adapter.jsonSet(
          { database: DB, key: b64(key), path: '$.a', value: '2', expected },
          signal()
        )
      ).rejects.toSatisfy(err => errorCode(err) === 'REDIS_CONFLICT');
      expect(replyText(await raw(['GET', key]))).toBe('plain');
    });

    it('lists indexes and reads one index', async () => {
      expect(await adapter.searchIndexes({ database: 0 }, signal())).toContain(index);
      expect(await adapter.searchIndexes({ database: 3 }, signal())).toEqual([]);
      const info = await adapter.searchIndexInfo({ database: 0, index }, signal());
      expect(info).toMatchObject({
        name: index,
        keyType: 'HASH',
        prefixes: [name('doc:')],
        numDocs: '2'
      });
      expect(info.fields.map(field => field.name)).toContain('age');
      expect(info.fields.find(field => field.name === 'age')?.type).toBe('NUMERIC');
    });

    it('runs a search as rows, in the tab and in the console grid', async () => {
      const query = vectorOnly ? `*=>[KNN 2 @vec $v]` : '@age:[35 50]';
      const args = vectorOnly
        ? ['PARAMS', '2', 'v', VECTOR_B, 'RETURN', '1', 'age']
        : ['RETURN', '1', 'name'];
      const result = await adapter.searchQuery(
        { database: 0, index, mode: 'search', query, args },
        signal()
      );
      expect(result.columns[0]).toBe('key');
      expect(result.rows[0]).toMatchObject({ key: name('doc:2') });
      if (vectorOnly) {
        expect(result.total).toBe('2');
        expect(result.rows[0]!.age).toBe('40');
      } else {
        expect(result.total).toBe('1');
        expect(result.rows).toEqual([{ key: name('doc:2'), name: 'Bob' }]);
      }

      const grid = await console(
        vectorOnly
          ? `FT.SEARCH ${index} "*=>[KNN 1 @vec $v]" PARAMS 2 v ${VECTOR_A} RETURN 1 age`
          : `FT.SEARCH ${index} "@name:Ann"`
      );
      expect(grid.fields.map(field => field.name)[0]).toBe('key');
      expect(grid.rows[0]).toMatchObject({ key: name('doc:1'), age: '30' });
      expect(grid.messages).toContain('1 matching in all.');
    });

    it('aggregates where the server has FT.AGGREGATE', async ({ skip }) => {
      if (!features.aggregate) skip();
      const result = await adapter.searchQuery(
        {
          database: 0,
          index,
          mode: 'aggregate',
          query: '*',
          args: ['GROUPBY', '0', 'REDUCE', 'SUM', '1', '@age', 'AS', 'total']
        },
        signal()
      );
      expect(result.rows).toEqual([{ total: '70' }]);
      const grid = await console(`FT.AGGREGATE ${index} * LOAD 1 @name SORTBY 2 @name ASC`);
      expect(grid.rows).toEqual([{ name: 'Ann' }, { name: 'Bob' }]);
    });

    it('refuses an unknown index with the server message', async () => {
      await expect(
        adapter.searchIndexInfo({ database: 0, index: `${index}-missing` }, signal())
      ).rejects.toThrow(/not found|Unknown index|no such index/i);
    });
  });
}
