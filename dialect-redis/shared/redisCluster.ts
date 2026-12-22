// ──────────────────────────────────────────────
// The cluster's nodes and slots: what `CLUSTER NODES` and `CLUSTER INFO`
// say, parsed into rows the Cluster tab shows, with each master's own INFO figures. `CLUSTER NODES` is read rather
// than `CLUSTER SHARDS` because every Redis and Valkey version that has a cluster answers it.
// Process-neutral: no Node, Electron or React imports.
// ──────────────────────────────────────────────

import { parseRedisInfo } from './redisInfo';

export interface RedisClusterNodeRow {
  id: string;
  /** `host:port` as the cluster announces it. */
  address: string;
  role: 'master' | 'replica';
  /** A replica's master id. */
  masterId: string | null;
  /** `myself`, `fail`, `fail?`, `handshake`, `noaddr`, `nofailover`… without the role. */
  flags: string[];
  /** Slot ranges served, `0-5460 5462`; empty for a replica. */
  slots: string;
  slotCount: number;
  connected: boolean;
  /** `fail` or `fail?` is among the flags. */
  failing: boolean;
  /** From the node's own INFO (masters only; null when it could not be read). */
  usedMemory: string | null;
  clients: string | null;
  opsPerSec: string | null;
  keys: string | null;
  version: string | null;
}

export interface RedisClusterOverview {
  /** `cluster_state`: `ok` or `fail`. */
  state: string;
  slotsAssigned: string;
  slotsOk: string;
  knownNodes: string;
  /** Masters serving at least one slot. */
  size: string;
  nodes: RedisClusterNodeRow[];
}

/** Masters first by their first slot, each followed by its replicas. */
function orderNodes(rows: RedisClusterNodeRow[]): RedisClusterNodeRow[] {
  const firstSlot = (row: RedisClusterNodeRow) => {
    const first = /^(\d+)/.exec(row.slots)?.[1];
    return first === undefined ? Number.MAX_SAFE_INTEGER : Number(first);
  };
  const masters = rows
    .filter(row => row.role === 'master')
    .sort((a, b) => firstSlot(a) - firstSlot(b));
  const out: RedisClusterNodeRow[] = [];
  for (const master of masters) {
    out.push(master, ...rows.filter(row => row.masterId === master.id));
  }
  // Replicas of a master that is not listed (it left) still show, at the end.
  out.push(...rows.filter(row => !out.includes(row)));
  return out;
}

/** Counts the slots of `0-5460 5462 [5463->-id]` (migrating/importing markers are not served slots). */
function countSlots(ranges: string[]): number {
  let count = 0;
  for (const range of ranges) {
    if (range.startsWith('[')) continue;
    const [from, to] = range.split('-').map(Number);
    if (from === undefined || !Number.isFinite(from)) continue;
    count += to === undefined || !Number.isFinite(to) ? 1 : to - from + 1;
  }
  return count;
}

/** Parses `CLUSTER NODES`: one node per line, `id addr flags master ping pong epoch link slots…`. */
export function parseClusterNodes(text: string): RedisClusterNodeRow[] {
  const rows: RedisClusterNodeRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 8) continue;
    const [id, addr, flagText, master, , , , link, ...slots] = parts;
    const flags = (flagText ?? '').split(',').filter(Boolean);
    const isMaster = flags.includes('master');
    const served = slots.filter(range => !range.startsWith('['));
    rows.push({
      id: id ?? '',
      // `host:port@cport[,hostname]`: the client address only.
      address: (addr ?? '').split('@')[0] ?? '',
      role: isMaster ? 'master' : 'replica',
      masterId: !isMaster && master && master !== '-' ? master : null,
      flags: flags.filter(flag => flag !== 'master' && flag !== 'slave' && flag !== 'replica'),
      slots: served.join(' '),
      slotCount: countSlots(served),
      connected: link === 'connected',
      failing: flags.includes('fail') || flags.includes('fail?'),
      usedMemory: null,
      clients: null,
      opsPerSec: null,
      keys: null,
      version: null
    });
  }
  return orderNodes(rows);
}

/** Adds a master's own INFO figures to its row. */
export function withNodeInfo(row: RedisClusterNodeRow, infoText: string): RedisClusterNodeRow {
  const info = parseRedisInfo(infoText);
  const field = (name: string): string | null => (Object.hasOwn(info, name) ? info[name] : null);
  const keyspace = field('db0');
  return {
    ...row,
    usedMemory: field('used_memory_human'),
    clients: field('connected_clients'),
    opsPerSec: field('instantaneous_ops_per_sec'),
    keys: keyspace ? (/keys=(\d+)/.exec(keyspace)?.[1] ?? null) : null,
    version: field('valkey_version') ?? field('redis_version')
  };
}

/** Parses `CLUSTER INFO`'s `key:value` lines into the overview's header. */
export function parseClusterInfo(text: string): Omit<RedisClusterOverview, 'nodes'> {
  const info = parseRedisInfo(text);
  return {
    state: info.cluster_state ?? 'unknown',
    slotsAssigned: info.cluster_slots_assigned ?? '0',
    slotsOk: info.cluster_slots_ok ?? '0',
    knownNodes: info.cluster_known_nodes ?? '0',
    size: info.cluster_size ?? '0'
  };
}
