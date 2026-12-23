import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DialectStreamSink } from '@host/worker/dialect';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type {
  RedisStreamAction,
  RedisStreamTailEntry
} from '@ext/dialect-redis/shared/redisStreams';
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

async function waitFor(check: () => boolean, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

for (const server of SERVERS) {
  describe.skipIf(!server.port)(`RedisAdapter stream tools (${server.name})`, () => {
    const prefix = `darang:int:stream:${Date.now()}:`;
    const name = (suffix: string) => `${prefix}${suffix}`;
    const config = (readOnly = false): ConnectionConfig => ({
      id: `redis-stream-${server.name}-${readOnly}`,
      name: 'Redis streams',
      dialect: 'redis',
      user: '',
      host: server.host,
      port: server.port ?? 6379,
      ...(readOnly && { redisOptions: { readOnly: true } })
    });
    const adapter = new RedisAdapter();
    const readOnly = new RedisAdapter();
    const other = (args: (string | Buffer)[]) =>
      adapter.getMetadataClient(DB).then(c => sendBinarySafe(c, args));
    const act = (key: string, action: RedisStreamAction) =>
      adapter.streamAction({ database: DB, key: b64(key), action }, signal());

    /** A stream with three entries, group `g` read by consumer `alice` (all three pending). */
    async function seeded(suffix: string): Promise<{ key: string; ids: string[] }> {
      const key = name(suffix);
      const ids: string[] = [];
      for (const n of [1, 2, 3]) {
        ids.push(replyText(await other(['XADD', key, `${n}-1`, 'n', String(n)])));
      }
      await act(key, { kind: 'groupCreate', group: b64('g'), id: '0', mkstream: false });
      await other(['XREADGROUP', 'GROUP', 'g', 'alice', 'COUNT', '10', 'STREAMS', key, '>']);
      return { key, ids };
    }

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

    it('reads the stream info and its groups', async () => {
      const { key } = await seeded('info');
      const { info, groups } = await adapter.streamInfo({ database: DB, key: b64(key) }, signal());
      expect(info).toMatchObject({
        length: '3',
        groups: '1',
        lastGeneratedId: '3-1',
        firstEntryId: '1-1',
        lastEntryId: '3-1'
      });
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({
        name: { display: 'g' },
        consumers: '1',
        pending: '3',
        lastDeliveredId: '3-1'
      });
    });

    it('lists consumers and pages the pending list, by consumer and idle time', async () => {
      const { key, ids } = await seeded('pending');
      const consumers = await adapter.streamConsumers(
        { database: DB, key: b64(key), group: b64('g') },
        signal()
      );
      expect(consumers.map(c => [c.name.display, c.pending])).toEqual([['alice', '3']]);

      const first = await adapter.streamPending(
        { database: DB, key: b64(key), group: b64('g'), count: 2 },
        signal()
      );
      expect(first.total).toBe('3');
      expect(first.minId).toBe('1-1');
      expect(first.maxId).toBe('3-1');
      expect(first.consumers.map(c => [c.name.display, c.pending])).toEqual([['alice', '3']]);
      expect(first.entries.map(e => e.id)).toEqual(ids.slice(0, 2));
      expect(first.entries[0]).toMatchObject({ consumer: { display: 'alice' }, deliveries: '1' });
      expect(first.nextAfter).toBe('2-1');

      const second = await adapter.streamPending(
        { database: DB, key: b64(key), group: b64('g'), count: 2, after: first.nextAfter! },
        signal()
      );
      expect(second.entries.map(e => e.id)).toEqual(['3-1']);
      expect(second.nextAfter).toBeNull();

      const nobody = await adapter.streamPending(
        { database: DB, key: b64(key), group: b64('g'), count: 10, consumer: b64('bob') },
        signal()
      );
      expect(nobody.entries).toEqual([]);
      const idle = await adapter.streamPending(
        { database: DB, key: b64(key), group: b64('g'), count: 10, minIdleMs: 3_600_000 },
        signal()
      );
      expect(idle.entries).toEqual([]);
    });

    it('acknowledges, claims and auto-claims pending entries', async () => {
      const { key } = await seeded('claim');
      expect(await act(key, { kind: 'ack', group: b64('g'), ids: ['1-1'] })).toEqual({
        count: '1'
      });
      const claimed = await act(key, {
        kind: 'claim',
        group: b64('g'),
        consumer: b64('bob'),
        minIdleMs: 0,
        ids: ['2-1']
      });
      expect(claimed).toEqual({ count: '1', ids: ['2-1'] });
      const auto = await act(key, {
        kind: 'autoclaim',
        group: b64('g'),
        consumer: b64('carol'),
        minIdleMs: 0,
        start: '0-0',
        count: 10
      });
      expect(auto.ids).toEqual(['2-1', '3-1']);
      expect(auto.nextStart).toBe('0-0');

      const pending = await adapter.streamPending(
        { database: DB, key: b64(key), group: b64('g'), count: 10 },
        signal()
      );
      expect(pending.entries.map(e => [e.id, e.consumer.display])).toEqual([
        ['2-1', 'carol'],
        ['3-1', 'carol']
      ]);
    });

    it('creates, moves and destroys groups, deletes a consumer, and says when a group exists or is gone', async () => {
      const key = name('groups');
      expect(
        await act(key, { kind: 'groupCreate', group: b64('fresh'), id: '$', mkstream: true })
      ).toEqual({ count: 'OK' });
      await expect(
        act(key, { kind: 'groupCreate', group: b64('fresh'), id: '$', mkstream: true })
      ).rejects.toMatchObject({ code: 'BUSYGROUP' });

      await other(['XADD', key, '5-0', 'a', '1']);
      expect(await act(key, { kind: 'groupSetId', group: b64('fresh'), id: '0' })).toEqual({
        count: '1'
      });
      await other(['XREADGROUP', 'GROUP', 'fresh', 'dave', 'STREAMS', key, '>']);
      expect(
        await act(key, { kind: 'consumerDelete', group: b64('fresh'), consumer: b64('dave') })
      ).toEqual({ count: '1' });
      expect(await act(key, { kind: 'groupDestroy', group: b64('fresh') })).toEqual({
        count: '1'
      });
      await expect(
        adapter.streamConsumers({ database: DB, key: b64(key), group: b64('fresh') }, signal())
      ).rejects.toMatchObject({ code: 'NOGROUP' });
    });

    it('trims by length and by minimum id', async () => {
      const key = name('trim');
      for (let n = 1; n <= 10; n++) await other(['XADD', key, `${n}-0`, 'n', String(n)]);
      expect(
        await act(key, { kind: 'trim', strategy: 'maxlen', threshold: '6', approximate: false })
      ).toEqual({ count: '4' });
      expect(
        await act(key, { kind: 'trim', strategy: 'minid', threshold: '8-0', approximate: false })
      ).toEqual({ count: '3' });
      expect(replyText(await other(['XLEN', key]))).toBe('3');
    });

    it('refuses every stream write on a read-only connection', async () => {
      const { key } = await seeded('readonly');
      await expect(
        readOnly.streamAction(
          { database: DB, key: b64(key), action: { kind: 'ack', group: b64('g'), ids: ['1-1'] } },
          signal()
        )
      ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });
      // Reads still work there.
      const { info } = await readOnly.streamInfo({ database: DB, key: b64(key) }, signal());
      expect(info.length).toBe('3');
    });

    it('tails new entries only, in order and binary-safe, and its cleanup frees the blocked client', async () => {
      const key = name('tail');
      await other(['XADD', key, '1-0', 'old', 'x']);
      const items: RedisStreamTailEntry[] = [];
      const failures: unknown[] = [];
      const sink: DialectStreamSink<RedisStreamTailEntry> = {
        push: item => items.push(item),
        fail: err => failures.push(err)
      };
      const before = adapter.getTrackedClientCount();
      const ac = new AbortController();
      const cleanup = await adapter.openStreamTail(
        { database: DB, key: b64(key), from: '$' },
        sink,
        { streamId: 'tail-1', signal: ac.signal }
      );
      expect(adapter.getTrackedClientCount()).toBe(before + 1);

      await other(['XADD', key, '2-0', 'a', '1']);
      await other(['XADD', key, '3-0', Buffer.from([0xff, 0x00]), 'b']);
      await waitFor(() => items.length === 2);
      expect(items.map(i => i.id)).toEqual(['2-0', '3-0']);
      expect(items[0]?.fields[0]).toMatchObject({
        field: { display: 'a' },
        value: { display: '1' }
      });
      expect(items[1]?.fields[0]?.field).toMatchObject({ bytes: b64(Buffer.from([0xff, 0x00])) });

      const started = Date.now();
      ac.abort();
      await cleanup();
      // Destroyed, not waiting out the 2 s block.
      expect(Date.now() - started).toBeLessThan(1_500);
      expect(adapter.getTrackedClientCount()).toBe(before);
      expect(failures).toEqual([]);

      // Entries added after cleanup are not read.
      await other(['XADD', key, '4-0', 'late', '1']);
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(items).toHaveLength(2);
    });

    it('tails from a given id, and leaves no client behind after 20 open/close cycles', async () => {
      const key = name('tail-cycle');
      await other(['XADD', key, '1-0', 'a', '1']);
      await other(['XADD', key, '2-0', 'a', '2']);
      const items: RedisStreamTailEntry[] = [];
      const sink: DialectStreamSink<RedisStreamTailEntry> = {
        push: item => items.push(item),
        fail: () => undefined
      };
      const ac = new AbortController();
      const cleanup = await adapter.openStreamTail(
        { database: DB, key: b64(key), from: '1-0' },
        sink,
        { streamId: 'tail-from', signal: ac.signal }
      );
      await waitFor(() => items.length === 1);
      expect(items[0]?.id).toBe('2-0');
      ac.abort();
      await cleanup();

      const before = adapter.getTrackedClientCount();
      for (let i = 0; i < 20; i++) {
        const cycle = new AbortController();
        const done = await adapter.openStreamTail(
          { database: DB, key: b64(key), from: '$' },
          sink,
          { streamId: `tail-cycle-${i}`, signal: cycle.signal }
        );
        cycle.abort();
        await done();
      }
      expect(adapter.getTrackedClientCount()).toBe(before);
      const clients = replyText(await other(['CLIENT', 'LIST', 'TYPE', 'normal']));
      expect(clients.split('\n').filter(line => / cmd=xread/.test(line))).toEqual([]);
    });

    it('fails the tail with a clear error when the key is not a stream', async () => {
      const key = name('not-a-stream');
      await other(['SET', key, 'v']);
      await expect(
        adapter.openStreamTail(
          { database: DB, key: b64(key), from: '$' },
          { push: () => undefined, fail: () => undefined },
          { streamId: 'tail-wrong', signal: new AbortController().signal }
        )
      ).rejects.toMatchObject({ code: 'WRONGTYPE' });
    });
  });
}
