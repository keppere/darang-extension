import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DialectStreamSink } from '@host/worker/dialect';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { RedisPubSubMessage } from '@ext/dialect-redis/shared';
import type { RedisScanCursor } from '@ext/dialect-redis/shared/redisKeys';
import { RedisAdapter } from './RedisAdapter';
import { replyText } from './redisBytes';
import { sendBinarySafe } from './redisCommand';
import { RedisClusterClient } from './redisCluster';

// A 3-master, 3-replica cluster (`darang-redis-cluster`, or six local redis-server nodes made with
// `redis-cli --cluster create … --cluster-replicas 1`). REDIS_CLUSTER_TEST_PORT names one node.
// REDIS_CLUSTER_FAILOVER=1 also runs the failover test, which kills one master process (by port, with
// REDIS_CLUSTER_RESTART naming a shell command that brings it back as a replica).
const HOST = process.env.REDIS_CLUSTER_TEST_HOST ?? '127.0.0.1';
const PORT = process.env.REDIS_CLUSTER_TEST_PORT
  ? Number(process.env.REDIS_CLUSTER_TEST_PORT)
  : undefined;
const PASSWORD = process.env.REDIS_CLUSTER_TEST_PASSWORD ?? '';
const FAILOVER = process.env.REDIS_CLUSTER_FAILOVER === '1';

const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64');
const signal = () => new AbortController().signal;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('timed out');
    await sleep(100);
  }
}

describe.skipIf(!PORT)('RedisAdapter cluster mode', () => {
  const prefix = `darang:int:cluster:${Date.now()}:`;
  const config = (extra: Partial<ConnectionConfig> = {}): ConnectionConfig => ({
    id: 'redis-cluster',
    name: 'Redis cluster',
    dialect: 'redis',
    user: '',
    host: HOST,
    port: PORT ?? 7000,
    redisOptions: { mode: 'cluster' },
    ...extra
  });
  const adapter = new RedisAdapter();
  const meta = () => adapter.getMetadataClient(0);
  const run = async (args: (string | Buffer)[]) => sendBinarySafe(await meta(), args);
  const consoleRun = (sql: string) =>
    adapter.query(sql, undefined, 'db0', undefined, undefined, undefined, undefined, {
      sessionKey: 'console-1'
    });
  const keys = Array.from({ length: 3000 }, (_, i) => `${prefix}k${i}`);

  async function scanAll(cursor?: RedisScanCursor) {
    const found = new Set<string>();
    let next = cursor;
    let restarted = 0;
    for (let page = 0; page < 200; page++) {
      const result = await adapter.scanKeys(
        { database: 0, match: `${prefix}*`, pageKeys: 40, ...(next && { cursor: next }) },
        signal()
      );
      for (const key of result.keys) found.add(key.display);
      restarted += result.restartedNodes ?? 0;
      if (result.done) return { found, restarted };
      next = result.cursor;
    }
    throw new Error('scan did not finish');
  }

  beforeAll(async () => {
    await adapter.connect(config(), PASSWORD);
    await Promise.all(keys.map(key => run(['SET', key, 'v'])));
  });

  afterAll(async () => {
    if (adapter.getTrackedClientCount() > 0) {
      await Promise.all(keys.map(key => run(['DEL', key]).catch(() => undefined)));
      await run(['DEL', `{${prefix}t}a`, `{${prefix}t}b`, `{${prefix}t}c`]).catch(() => undefined);
    }
    await adapter.disconnect();
  });

  it('connects to the whole cluster, with db0 only', async () => {
    expect(await adapter.getDatabases()).toEqual(['db0']);
    expect(await adapter.getVersion()).toMatch(/cluster of 3 masters/);
    expect(await adapter.getConnectionNote()).toBe('Cluster with 3 masters.');
    await expect(adapter.getMetadataClient(1)).rejects.toMatchObject({ code: 'REDIS_CLUSTER_DB' });
    expect(await meta()).toBeInstanceOf(RedisClusterClient);
  });

  it('refuses a tunnel and a database other than 0 at connect', async () => {
    const other = new RedisAdapter();
    await expect(
      other.connect(config({ sshTunnel: { hostId: 'h' } } as Partial<ConnectionConfig>), PASSWORD)
    ).rejects.toMatchObject({ code: 'REDIS_CLUSTER_TUNNEL' });
    await expect(other.connect(config({ database: 'db2' }), PASSWORD)).rejects.toMatchObject({
      code: 'REDIS_CLUSTER_DB'
    });
    expect(other.getTrackedClientCount()).toBe(0);
  });

  it('scans every master and finds each key once', async () => {
    const { found } = await scanAll();
    expect(found.size).toBe(keys.length);
    // Every master holds some of them.
    const client = (await meta()) as RedisClusterClient;
    const perShard = await Promise.all(
      client
        .shards()
        .map(shard =>
          client.sendToNode(shard.node, ['DBSIZE']).then(reply => Number(replyText(reply)))
        )
    );
    expect(perShard.every(size => size > 0)).toBe(true);
  });

  it('routes key reads and runs whole-cluster commands on every master', async () => {
    const info = await adapter.keyInfo({ database: 0, key: b64(keys[7]!) }, signal());
    expect(info.type).toBe('string');
    expect(Number(replyText(await run(['DBSIZE'])))).toBeGreaterThanOrEqual(keys.length);
    const matched = (await run(['KEYS', `${prefix}k1*`])) as Buffer[];
    expect(matched.length).toBe(keys.filter(key => key.startsWith(`${prefix}k1`)).length);
    expect(replyText(await run(['INFO', 'server']))).toMatch(/# Node .*\r\n# Server/);
    await expect(run(['SCAN', '0'])).rejects.toMatchObject({ code: 'REDIS_CLUSTER_SCAN' });
  });

  it('edits under WATCH on the key’s own master, and refuses a cross-slot rename', async () => {
    const key = keys[3]!;
    await adapter.saveKey(
      {
        database: 0,
        key: b64(key),
        type: 'string',
        edits: [{ kind: 'string.set', value: b64('v2'), expected: b64('v') }]
      },
      signal()
    );
    expect(replyText(await run(['GET', key]))).toBe('v2');
    await expect(
      adapter.saveKey(
        {
          database: 0,
          key: b64(key),
          type: 'string',
          edits: [{ kind: 'string.set', value: b64('v3'), expected: b64('v') }]
        },
        signal()
      )
    ).rejects.toMatchObject({ code: 'REDIS_CONFLICT' });

    const tagged = `{${prefix}t}a`;
    await adapter.createKey(
      { database: 0, key: b64(tagged), value: { type: 'string', value: b64('x') } },
      signal()
    );
    await expect(
      adapter.saveKey(
        {
          database: 0,
          key: b64(tagged),
          type: 'string',
          edits: [],
          newKey: b64(`${prefix}elsewhere-${Date.now()}`)
        },
        signal()
      )
    ).rejects.toMatchObject({ code: 'REDIS_CROSSSLOT' });
    await adapter.saveKey(
      { database: 0, key: b64(tagged), type: 'string', edits: [], newKey: b64(`{${prefix}t}b`) },
      signal()
    );
    expect(replyText(await run(['GET', `{${prefix}t}b`]))).toBe('x');
    // Every leased edit client was released.
    expect(adapter.getTrackedClientCount()).toBe(1);
  });

  it('runs a console transaction on the node of its first key, and explains a cross-slot command', async () => {
    const result = await consoleRun(`MULTI\nSET {${prefix}t}c 1\nINCR {${prefix}t}c\nEXEC`);
    expect(JSON.stringify(result)).toContain('2');
    expect(replyText(await run(['GET', `{${prefix}t}c`]))).toBe('2');
    await expect(consoleRun(`MGET ${keys[0]} ${keys[1]} ${keys[2]}`)).rejects.toThrow(
      /same hash slot/
    );
    await adapter.releaseSession('console-1');
  });

  it('subscribes and receives a message published anywhere in the cluster', async () => {
    const items: RedisPubSubMessage[] = [];
    const sink: DialectStreamSink<RedisPubSubMessage> = {
      push: item => items.push(item),
      fail: () => undefined
    };
    const ac = new AbortController();
    const cleanup = await adapter.openPubSubStream({ database: 0 }, sink, {
      streamId: 'ps-1',
      signal: ac.signal
    });
    await adapter.pubsubSubscribe({ streamId: 'ps-1', channels: [`${prefix}news`] });
    await adapter.pubsubPublish({ database: 0, channel: `${prefix}news`, payload: 'hello' });
    await waitFor(() => items.length === 1);
    expect(items[0]?.payload.display).toBe('hello');

    // Sharded: SSUBSCRIBE on the channel's own master, SPUBLISH routed by the channel's slot.
    const subscribed = await adapter.pubsubSubscribe({
      streamId: 'ps-1',
      shardChannels: [`${prefix}shard-a`, `{${prefix}x}shard-b`]
    });
    expect(subscribed.shardChannels).toEqual([`${prefix}shard-a`, `{${prefix}x}shard-b`]);
    await adapter.pubsubPublish({
      database: 0,
      channel: `${prefix}shard-a`,
      payload: 'one',
      sharded: true
    });
    await adapter.pubsubPublish({
      database: 0,
      channel: `{${prefix}x}shard-b`,
      payload: 'two',
      sharded: true
    });
    await waitFor(() => items.length === 3);
    expect(
      items
        .slice(1)
        .map(item => [item.channel.display, item.payload.display])
        .sort()
    ).toEqual([
      [`${prefix}shard-a`, 'one'],
      [`{${prefix}x}shard-b`, 'two']
    ]);
    const after = await adapter.pubsubUnsubscribe({
      streamId: 'ps-1',
      shardChannels: [`${prefix}shard-a`]
    });
    expect(after.shardChannels).toEqual([`{${prefix}x}shard-b`]);
    ac.abort();
    await cleanup();
  });

  it.skipIf(!FAILOVER)(
    'finds every key when a master fails during a scan, restarting that shard and saying so',
    async () => {
      const first = await adapter.scanKeys(
        { database: 0, match: `${prefix}*`, pageKeys: 40 },
        signal()
      );
      expect(first.done).toBe(false);
      const found = new Set(first.keys.map(key => key.display));

      // Kill the master that serves slot 0; its replica takes over after the node timeout.
      const client = (await meta()) as RedisClusterClient;
      const victim = client.shards()[0]!.node;
      // The first page left that shard part-way through.
      expect(first.cursor[client.shards()[0]!.nodeId]).toMatch(/^[1-9]/);
      const pid = /process_id:(\d+)/.exec(
        replyText(await client.sendToNode(victim, ['INFO', 'server']))
      )?.[1];
      process.kill(Number(pid), 'SIGKILL');
      // Wait until the others mark it failed and its replica serves slot 0.
      const witness = client.shards().find(shard => shard.node !== victim)!.node;
      await waitFor(() => {
        const nodes = execFileSync('redis-cli', [
          '-h',
          witness.host,
          '-p',
          String(witness.port),
          'CLUSTER',
          'NODES'
        ]).toString();
        const state = execFileSync('redis-cli', [
          '-h',
          witness.host,
          '-p',
          String(witness.port),
          'CLUSTER',
          'INFO'
        ]).toString();
        // Another node now serves slot 0 as a healthy master (PFAIL alone is not enough).
        return (
          nodes
            .split('\n')
            .some(
              line =>
                / master /.test(` ${line.split(' ')[2]?.replace(/,/g, ' ')} `) &&
                !/fail/.test(line) &&
                / 0-\d+/.test(line) &&
                !line.includes(`:${victim.port}@`)
            ) && /cluster_state:ok/.test(state)
        );
      }, 30_000);
      await sleep(500);

      const rest = await scanAll(first.cursor);
      for (const key of rest.found) found.add(key);
      expect(found.size).toBe(keys.length);
      expect(rest.restarted).toBeGreaterThan(0);

      if (process.env.REDIS_CLUSTER_RESTART) {
        execFileSync('sh', [
          '-c',
          process.env.REDIS_CLUSTER_RESTART.replaceAll('{port}', String(victim.port))
        ]);
      }
    },
    90_000
  );
});
