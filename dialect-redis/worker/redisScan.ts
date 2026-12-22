// ──────────────────────────────────────────────
// Pull-based SCAN paging. One page calls SCAN on each node with a cursor left,
// round-robin, until it holds the page's key target or spent its time budget, then returns the per-node cursors. A sparse
// MATCH (many calls that return nothing) neither ends the scan early (only a `0` cursor finishes a node) nor holds the call:
// the budget returns an empty page with the cursor to go on from. Aborting the signal stops it between calls.
// ──────────────────────────────────────────────

import { yieldToEventLoop } from '@shared/utils/async';
import {
  REDIS_SCAN_BUDGET_MS,
  REDIS_SCAN_PAGE_KEYS,
  type RedisBytes,
  type RedisScanCursor,
  type RedisScanPage
} from '@ext/dialect-redis/shared/redisKeys';
import { toRedisBytes } from './redisBytes';

export interface ScanNodeReply {
  /** The node's next cursor; `0` when it has no more. */
  cursor: string;
  keys: Buffer[];
}

export interface ScanPageOptions {
  /** Every node of the server (one for a standalone server). */
  nodes: readonly string[];
  /** Absent: every node starts at `0`. */
  cursor?: RedisScanCursor;
  scan(node: string, cursor: string): Promise<ScanNodeReply>;
  pageKeys?: number;
  budgetMs?: number;
  signal: AbortSignal;
  now?: () => number;
}

function startPositions(nodes: readonly string[], cursor: RedisScanCursor | undefined) {
  if (!cursor) return new Map(nodes.map(node => [node, '0']));
  // A node the cursor no longer names finished in an earlier page.
  return new Map(
    nodes.filter(node => Object.hasOwn(cursor, node)).map(node => [node, cursor[node]])
  );
}

export async function scanPage(options: ScanPageOptions): Promise<RedisScanPage> {
  const {
    nodes,
    scan,
    signal,
    pageKeys = REDIS_SCAN_PAGE_KEYS,
    budgetMs = REDIS_SCAN_BUDGET_MS,
    now = Date.now
  } = options;
  const positions = startPositions(nodes, options.cursor);
  const started = now();
  // Exact within the page, which holds at most the key target plus one SCAN batch per node.
  const seen = new Set<string>();
  const keys: RedisBytes[] = [];
  let scanCalls = 0;
  const shouldStop = () => signal.aborted || keys.length >= pageKeys || now() - started >= budgetMs;

  let stopped = false;
  while (!stopped && positions.size > 0 && !signal.aborted) {
    for (const [node, position] of positions) {
      const reply = await scan(node, position);
      scanCalls++;
      for (const raw of reply.keys) {
        const key = toRedisBytes(raw);
        if (!seen.has(key.bytes)) {
          seen.add(key.bytes);
          keys.push(key);
        }
      }
      if (reply.cursor === '0') positions.delete(node);
      else positions.set(node, reply.cursor);
      // After each node's batch, so one slow or full node does not make the others run past the target or budget.
      if (shouldStop()) {
        stopped = true;
        break;
      }
      // Long scans let the worker take other messages (a cancel) between calls (D3a).
      await yieldToEventLoop();
    }
  }

  return { keys, cursor: Object.fromEntries(positions), done: positions.size === 0, scanCalls };
}

/**
 * Cluster mode: a cursor from an earlier page, against the shards now. Node ids are `firstSlot@host:port`; a shard whose
 * master moved (same first slot, new address) restarts from `0` under its new id, since a SCAN cursor belongs to one
 * node. A shard the cursor does not name finished in an earlier page.
 */
export function alignClusterCursor(
  nodes: readonly string[],
  cursor: RedisScanCursor | undefined
): { cursor: RedisScanCursor | undefined; restarted: string[] } {
  if (!cursor) return { cursor, restarted: [] };
  const slotOf = (nodeId: string) => nodeId.slice(0, nodeId.indexOf('@'));
  const bySlot = new Map(Object.keys(cursor).map(nodeId => [slotOf(nodeId), nodeId]));
  const aligned: Record<string, string> = {};
  const restarted: string[] = [];
  for (const node of nodes) {
    if (Object.hasOwn(cursor, node)) {
      aligned[node] = cursor[node];
      continue;
    }
    const previous = bySlot.get(slotOf(node));
    if (previous !== undefined) {
      aligned[node] = '0';
      restarted.push(node);
    }
  }
  return { cursor: aligned, restarted };
}
