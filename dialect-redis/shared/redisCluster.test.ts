import { describe, expect, it } from 'vitest';
import { parseClusterInfo, parseClusterNodes, withNodeInfo } from './redisCluster';

const NODES = [
  '9a09 127.0.0.1:7003@17003 slave 8fbe 0 1797876489080 3 connected',
  '8fbe 127.0.0.1:7002@17002 master - 0 1797876489381 3 connected 10923-16383',
  '71e6 127.0.0.1:7000@17000 slave,fail 4ec5 0 1797876489180 17 disconnected',
  '4ec5 127.0.0.1:7004@17004 master - 0 1797876489180 17 connected 0-5460',
  '0b88 127.0.0.1:7001@17001,node-b myself,master - 0 0 2 connected 5461-10921 10922 [10922->-8fbe]',
  'dc3b 127.0.0.1:7005@17005 slave 0b88 0 1797876489381 2 connected'
].join('\n');

describe('parseClusterNodes', () => {
  it('orders masters by slot, each followed by its replicas, with slots counted and health flagged', () => {
    const rows = parseClusterNodes(NODES);
    expect(rows.map(row => [row.address, row.role])).toEqual([
      ['127.0.0.1:7004', 'master'],
      ['127.0.0.1:7000', 'replica'],
      ['127.0.0.1:7001', 'master'],
      ['127.0.0.1:7005', 'replica'],
      ['127.0.0.1:7002', 'master'],
      ['127.0.0.1:7003', 'replica']
    ]);
    expect(rows[0]).toMatchObject({
      slots: '0-5460',
      slotCount: 5461,
      failing: false,
      connected: true
    });
    expect(rows[1]).toMatchObject({
      masterId: '4ec5',
      failing: true,
      connected: false,
      flags: ['fail']
    });
    // A migrating marker is not a served slot.
    expect(rows[2]).toMatchObject({
      slots: '5461-10921 10922',
      slotCount: 5462,
      flags: ['myself']
    });
  });
});

describe('withNodeInfo and parseClusterInfo', () => {
  it('reads a master’s figures from its INFO', () => {
    const [row] = parseClusterNodes(NODES);
    expect(
      withNodeInfo(
        row!,
        '# Server\r\nredis_version:7.0.15\r\n# Clients\r\nconnected_clients:4\r\n# Memory\r\nused_memory_human:3.90M\r\n# Stats\r\ninstantaneous_ops_per_sec:12\r\n# Keyspace\r\ndb0:keys=4992,expires=0,avg_ttl=0'
      )
    ).toMatchObject({
      version: '7.0.15',
      clients: '4',
      usedMemory: '3.90M',
      opsPerSec: '12',
      keys: '4992'
    });
  });

  it('reads the cluster state', () => {
    expect(
      parseClusterInfo(
        'cluster_state:fail\r\ncluster_slots_assigned:16384\r\ncluster_slots_ok:10923\r\ncluster_known_nodes:6\r\ncluster_size:3'
      )
    ).toEqual({
      state: 'fail',
      slotsAssigned: '16384',
      slotsOk: '10923',
      knownNodes: '6',
      size: '3'
    });
  });
});
