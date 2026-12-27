import { describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import {
  assertClusterReachableDirectly,
  buildRedisClusterOptions,
  clusterError,
  mergeMemoryStats,
  openRedisCluster,
  RedisClusterClient,
  routingKey,
  type ClusterNodeHandle,
  type RedisClusterHandle
} from './redisCluster';

const words = (args: readonly (string | Buffer)[]) => args.map(String);

describe('routingKey', () => {
  it('takes the first key by command shape', () => {
    expect(routingKey(['GET', 'a'])).toBe('a');
    expect(routingKey(['XINFO', 'STREAM', 's'])).toBe('s');
    expect(routingKey(['XGROUP', 'CREATE', 's', 'g', '$'])).toBe('s');
    expect(routingKey(['OBJECT', 'ENCODING', 'k'])).toBe('k');
    expect(routingKey(['MEMORY', 'USAGE', 'k'])).toBe('k');
    expect(routingKey(['XREAD', 'COUNT', '5', 'BLOCK', '0', 'STREAMS', 'st', '$'])).toBe('st');
    expect(routingKey(['EVAL', 'return 1', '1', 'k1'])).toBe('k1');
    expect(routingKey(['EVAL', 'return 1', '0'])).toBeUndefined();
    expect(routingKey(['BLMPOP', '0', '2', 'l1', 'l2', 'LEFT'])).toBe('l1');
    expect(routingKey(['BITOP', 'AND', 'dest', 'a', 'b'])).toBe('dest');
    expect(routingKey(['SPUBLISH', 'chan', 'm'])).toBe('chan');
  });

  it('has no key for keyless commands, module search and a bare command', () => {
    for (const args of [
      ['PING'],
      ['INFO', 'server'],
      ['CLUSTER', 'KEYSLOT', 'k'],
      ['PUBLISH', 'c', 'm'],
      ['FT.SEARCH', 'idx', '*'],
      ['MEMORY', 'STATS'],
      ['DBSIZE']
    ]) {
      expect(routingKey(args)).toBeUndefined();
    }
  });
});

interface Sent {
  key: string | Buffer | undefined;
  args: string[];
}

function fakeCluster(nodeReplies: Record<string, (args: string[]) => unknown> = {}) {
  const sent: Sent[] = [];
  const nodes: ClusterNodeHandle[] = [0, 1, 2].map(i => ({
    id: `n${i}`,
    host: '10.0.0.1',
    port: 7000 + i,
    address: `10.0.0.1:${7000 + i}`
  }));
  const slots = Array.from({ length: 16_384 }, (_, slot) => ({
    master: nodes[slot < 5461 ? 0 : slot < 10923 ? 1 : 2]!
  }));
  const nodeSent: Array<{ node: string; args: string[] }> = [];
  const handle: RedisClusterHandle = {
    isOpen: true,
    connect: async () => undefined,
    close: async () => undefined,
    destroy: () => undefined,
    sendCommand: vi.fn(async (key, _ro, args) => {
      sent.push({ key, args: words(args) });
      if (words(args)[0] === 'MGET')
        throw Object.assign(new Error("CROSSSLOT Keys in request don't hash to the same slot"), {});
      return 'OK';
    }),
    slots,
    masters: nodes,
    nodeClient: async node => ({
      isOpen: true,
      info: async () => '',
      sendCommand: async args => {
        nodeSent.push({ node: node.address, args: words(args) });
        return nodeReplies[words(args)[0]!]?.(words(args)) ?? 'OK';
      }
    }),
    getSlotMaster: slot => slots[slot]!.master,
    _slots: { rediscover: async () => undefined },
    subscribe: async () => undefined,
    unsubscribe: async () => undefined,
    pSubscribe: async () => undefined,
    pUnsubscribe: async () => undefined,
    sSubscribe: async () => undefined,
    sUnsubscribe: async () => undefined,
    duplicate: () => fakeCluster(nodeReplies).handle,
    on: () => undefined
  };
  return { handle, sent, nodeSent };
}

describe('openRedisCluster', () => {
  it('reports what the server answered, not that no node could be used', async () => {
    let emit: (err: unknown) => void = () => undefined;
    const open = openRedisCluster(
      { id: 'c', name: 'c', dialect: 'redis', host: '10.0.0.1', port: 7000, user: '' },
      '',
      () => ({
        ...fakeCluster().handle,
        on: (_event, listener) => {
          emit = listener;
        },
        connect: () => {
          emit(new Error('ERR This instance has cluster support disabled'));
          return Promise.reject(new Error('All the root nodes are unavailable'));
        },
        // Closing reports an error of its own.
        destroy: () => emit(new Error('Socket closed unexpectedly'))
      }),
      () => false
    );
    await expect(open).rejects.toThrow('cluster support disabled');
  });
});

describe('RedisClusterClient', () => {
  it('lists each master once with the first slot it serves, ordered', () => {
    const { handle } = fakeCluster();
    expect(new RedisClusterClient(handle).shards().map(s => s.nodeId)).toEqual([
      '0@10.0.0.1:7000',
      '5461@10.0.0.1:7001',
      '10923@10.0.0.1:7002'
    ]);
  });

  it('pins a WATCH transaction to the watched key until EXEC', async () => {
    const { handle, sent } = fakeCluster();
    const client = new RedisClusterClient(handle);
    for (const args of [
      ['WATCH', 'k'],
      ['GET', 'k'],
      ['MULTI'],
      ['SET', 'k', 'v'],
      ['EXEC'],
      ['PING']
    ]) {
      await client.sendCommand(args);
    }
    expect(sent.map(s => [s.args[0], s.key])).toEqual([
      ['WATCH', 'k'],
      ['GET', 'k'],
      ['MULTI', 'k'],
      ['SET', 'k'],
      ['EXEC', 'k'],
      ['PING', undefined]
    ]);
  });

  it('sends a bare MULTI with its first keyed command, and answers an empty one itself', async () => {
    const { handle, sent } = fakeCluster();
    const client = new RedisClusterClient(handle);
    expect(await client.sendCommand(['MULTI'])).toBe('OK');
    expect(sent).toEqual([]);
    await client.sendCommand(['INCR', '{t}a']);
    await client.sendCommand(['INCR', '{t}b']);
    await client.sendCommand(['EXEC']);
    expect(sent.map(s => [s.args[0], s.key])).toEqual([
      ['MULTI', '{t}a'],
      ['INCR', '{t}a'],
      ['INCR', '{t}a'],
      ['EXEC', '{t}a']
    ]);
    expect(await client.sendCommand(['MULTI'])).toBe('OK');
    expect(await client.sendCommand(['EXEC'])).toEqual([]);
    await client.sendCommand(['MULTI']);
    await expect(client.sendCommand(['PING'])).rejects.toMatchObject({
      code: 'REDIS_CLUSTER_MULTI'
    });
  });

  it('fans whole-cluster commands out to every master and refuses a console SCAN', async () => {
    const { handle, nodeSent } = fakeCluster({
      DBSIZE: () => '10',
      KEYS: () => [Buffer.from('a')],
      INFO: () => '# Server\r\nredis_version:7.2.0'
    });
    const client = new RedisClusterClient(handle);
    expect(await client.sendCommand(['DBSIZE'])).toBe('30');
    expect(await client.sendCommand(['KEYS', '*'])).toHaveLength(3);
    expect(String(await client.sendCommand(['INFO']))).toMatch(
      /^# Node 10\.0\.0\.1:7000\r\n# Server/
    );
    expect(await client.sendCommand(['FLUSHDB'])).toBe('OK');
    expect(nodeSent.filter(s => s.args[0] === 'FLUSHDB').map(s => s.node)).toHaveLength(3);
    await expect(client.sendCommand(['SCAN', '0'])).rejects.toMatchObject({
      code: 'REDIS_CLUSTER_SCAN'
    });
  });

  it('explains a cross-slot error and refuses a database other than 0', async () => {
    const { handle } = fakeCluster();
    const client = new RedisClusterClient(handle);
    await expect(client.sendCommand(['MGET', 'a', 'b'])).rejects.toMatchObject({
      code: 'CROSSSLOT',
      message: expect.stringContaining('{hash tag}')
    });
    expect(() => client.duplicate({ database: 3 })).toThrow(/only database 0/);
    expect(client.duplicate({ database: 0 })).toBeInstanceOf(RedisClusterClient);
    expect(clusterError(new Error('CLUSTERDOWN The cluster is down')).message).toMatch(
      /not every hash slot/
    );
  });
});

describe('buildRedisClusterOptions', () => {
  const base: ConnectionConfig = {
    id: 'c',
    name: 'c',
    dialect: 'redis',
    host: 'node-1',
    port: 7000,
    user: 'app',
    redisOptions: {
      mode: 'cluster',
      clusterNodes: 'node-2:7001, node-3',
      addressMap: '172.18.0.2:6379=127.0.0.1:17000'
    }
  };

  it('seeds from Host/Port and the extra nodes, shares the login, and maps announced addresses', () => {
    const options = buildRedisClusterOptions(base, 'pw', 3);
    expect(options.rootNodes.map(node => [node.socket?.host, node.socket?.port])).toEqual([
      ['node-1', 7000],
      ['node-2', 7001],
      ['node-3', 6379]
    ]);
    expect(options.defaults).toMatchObject({ username: 'app', password: 'pw' });
    expect(options).toMatchObject({ RESP: 3, useReplicas: false, minimizeConnections: true });
    const map = options.nodeAddressMap as (address: string) => unknown;
    expect(map('172.18.0.2:6379')).toEqual({ host: '127.0.0.1', port: 17000 });
    expect(map('10.0.0.9:6379')).toBeUndefined();
  });

  it('refuses a database other than 0 and a tunnel', () => {
    expect(() => buildRedisClusterOptions({ ...base, database: 'db1' }, '', 2)).toThrow(
      /only database 0/
    );
    expect(() =>
      assertClusterReachableDirectly({
        ...base,
        kubeTunnel: { clusterId: 'k' }
      } as ConnectionConfig)
    ).toThrow(/tunnel/);
  });
});

describe('mergeMemoryStats (R13)', () => {
  it('sums the figures that add up and works the ratios out again, as a map or a flat list', () => {
    const a = new Map<string, unknown>([
      ['peak.allocated', 100],
      ['total.allocated', 90],
      ['startup.allocated', 10],
      ['keys.count', 4],
      ['keys.bytes-per-key', 20],
      ['dataset.bytes', 40],
      ['dataset.percentage', 50],
      ['fragmentation', 1.5],
      ['db.0', new Map([['overhead.hashtable.main', 8]])]
    ]);
    const b = new Map<string, unknown>([
      ['peak.allocated', 200],
      ['total.allocated', 110],
      ['startup.allocated', 10],
      ['keys.count', 6],
      ['dataset.bytes', 60],
      ['fragmentation', 2.25]
    ]);
    const merged = mergeMemoryStats([a, b]) as Map<string, unknown>;
    expect(merged.get('total.allocated')).toBe(200);
    expect(merged.get('keys.count')).toBe(10);
    expect(merged.get('keys.bytes-per-key')).toBe(18);
    expect(merged.get('dataset.percentage')).toBeCloseTo(55.56, 1);
    expect(merged.get('fragmentation')).toBe(2.25);
    const flat = mergeMemoryStats([
      ['keys.count', '3', 'total.allocated', '50', 'startup.allocated', '10'],
      ['keys.count', '5', 'total.allocated', '50', 'startup.allocated', '10']
    ]) as unknown[];
    expect(flat).toEqual([
      'keys.count',
      8,
      'total.allocated',
      100,
      'startup.allocated',
      20,
      'keys.bytes-per-key',
      10
    ]);
    expect(mergeMemoryStats([a])).toBe(a);
  });
});
