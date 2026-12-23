import { redisError } from './redisErrors';
import { formatRedisScalar } from './redisReplyMapper';

/** Accepted inputs for `parseRedisInfo`: RESP2 text/bytes or a RESP3 verbatim string. */
export type RedisInfoInput =
  string | Uint8Array | { readonly format: string; readonly value: string | Uint8Array };

function isVerbatimObject(
  raw: RedisInfoInput
): raw is { readonly format: string; readonly value: string | Uint8Array } {
  return typeof raw === 'object' && raw !== null && !(raw instanceof Uint8Array);
}

/** Parses Redis `INFO` output (`key:value` lines, ignoring `#` section headers and blank lines). */
export function parseRedisInfo(raw: RedisInfoInput): Record<string, string> {
  const decoded = formatRedisScalar(raw);
  // RESP3 verbatim text payloads may arrive as raw `txt:...` strings instead of a VerbatimString object.
  const text = !isVerbatimObject(raw) && decoded.startsWith('txt:') ? decoded.slice(4) : decoded;
  const blocks = text.split(/^# Node \S+\r?$/m).filter(block => block.trim() !== '');
  // A cluster's INFO (worker/redisCluster.ts) is one `# Node host:port` block per master: one record for the cluster.
  return blocks.length > 1 && /^# Node /m.test(text)
    ? mergeClusterInfo(blocks.map(parseInfoLines))
    : parseInfoLines(text);
}

function parseInfoLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    out[trimmed.slice(0, colon)] = trimmed.slice(colon + 1);
  }
  return out;
}

/** Counters that add up across a cluster's masters; anything else is read from the first master. */
const ADDITIVE_INFO_FIELDS = new Set([
  'connected_clients',
  'blocked_clients',
  'tracking_clients',
  'used_memory',
  'used_memory_rss',
  'used_memory_dataset',
  'used_memory_overhead',
  'used_memory_lua',
  'total_connections_received',
  'total_commands_processed',
  'instantaneous_ops_per_sec',
  'total_net_input_bytes',
  'total_net_output_bytes',
  'rejected_connections',
  'expired_keys',
  'evicted_keys',
  'keyspace_hits',
  'keyspace_misses',
  'pubsub_channels',
  'pubsub_patterns',
  'pubsubshard_channels',
  'total_error_replies',
  'connected_slaves'
]);

/** `name=value,…` lines whose numbers add up: a database's keys and expiries, a command's calls and time. */
function addPairs(a: string, b: string): string {
  const sums = new Map<string, number>();
  const order: string[] = [];
  for (const part of `${a},${b}`.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq);
    const value = Number(part.slice(eq + 1));
    if (!sums.has(name)) order.push(name);
    sums.set(name, (sums.get(name) ?? 0) + (Number.isFinite(value) ? value : 0));
  }
  if (sums.has('usec') && sums.has('calls') && sums.has('usec_per_call')) {
    const calls = sums.get('calls') ?? 0;
    sums.set('usec_per_call', calls > 0 ? Number(((sums.get('usec') ?? 0) / calls).toFixed(2)) : 0);
  }
  // A database's average TTL is not a sum: keep the larger.
  if (sums.has('avg_ttl')) {
    const ttls = [a, b].map(line => Number(/(?:^|,)avg_ttl=(\d+)/.exec(line)?.[1] ?? 0));
    sums.set('avg_ttl', Math.max(...ttls));
  }
  return order.map(name => `${name}=${sums.get(name)}`).join(',');
}

/** One INFO record for a whole cluster: counters summed, per-database and per-command lines added up. */
export function mergeClusterInfo(nodes: readonly Record<string, string>[]): Record<string, string> {
  const out: Record<string, string> = { ...nodes[0] };
  for (const node of nodes.slice(1)) {
    for (const [key, value] of Object.entries(node)) {
      const current = out[key];
      if (current === undefined) out[key] = value;
      else if (
        ADDITIVE_INFO_FIELDS.has(key) &&
        Number.isFinite(Number(current)) &&
        Number.isFinite(Number(value))
      ) {
        out[key] = String(Number(current) + Number(value));
      } else if (
        /^db\d+$/.test(key) ||
        key.startsWith('cmdstat_') ||
        key.startsWith('errorstat_')
      ) {
        out[key] = addPairs(current, value);
      }
    }
  }
  return out;
}

function capitalizeProduct(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'Redis';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Formats the server product and version for the status bar, preferring `server_name` first
 * (e.g. Valkey 8+ reports `server_name:valkey`, `valkey_version:8.1.13`, `redis_version:7.2.4`),
 * then falling back to `valkey_version` / `redis_version`.
 */
export function formatRedisServerVersion(info: Record<string, string>): string {
  const serverName = info.server_name?.trim();
  if (serverName) {
    const product = capitalizeProduct(serverName);
    const namedVersion =
      info[`${serverName.toLowerCase()}_version`]?.trim() ||
      info.valkey_version?.trim() ||
      info.redis_version?.trim();
    return namedVersion ? `${product} ${namedVersion}` : product;
  }
  if (info.valkey_version?.trim()) {
    return `Valkey ${info.valkey_version.trim()}`;
  }
  if (info.redis_version?.trim()) {
    return `Redis ${info.redis_version.trim()}`;
  }
  return 'Redis';
}

/**
 * Parses a logical database identifier (`"0"`, `"db0"`, `"2"`, `"db2"`, or empty) into a
 * non-negative integer index. Throws `REDIS_INVALID_DB` on invalid input.
 */
export function parseRedisDbIndex(raw?: string): number {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return 0;
  const match = trimmed.match(/^(?:db)?(\d+)$/i);
  if (!match) {
    throw redisError(
      'REDIS_INVALID_DB',
      `Invalid Redis database "${trimmed}". Expected a logical database index such as 0 or db0.`
    );
  }
  const index = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(index) || index < 0) {
    throw redisError('REDIS_INVALID_DB', `Invalid Redis database index "${trimmed}".`);
  }
  return index;
}

/** Extracts logical database numbers present in `INFO keyspace` (`db0`, `db2`, …). */
export function parseKeyspaceDatabases(infoKeyspace: Record<string, string>): number[] {
  const indices = new Set<number>();
  for (const key of Object.keys(infoKeyspace)) {
    const match = key.match(/^db(\d+)$/);
    if (match) {
      const idx = Number.parseInt(match[1], 10);
      if (Number.isSafeInteger(idx) && idx >= 0) indices.add(idx);
    }
  }
  return [...indices].sort((a, b) => a - b);
}

/**
 * Formats the logical database list (`db0`, `db1`, …). Uses `CONFIG GET databases` count when
 * available; otherwise falls back to `db0` plus any databases listed in `INFO keyspace` (and
 * the currently selected `defaultDb`, if non-zero).
 */
export function formatRedisDatabaseList(
  configuredCount: number | null,
  keyspaceDbs: readonly number[],
  defaultDb = 0
): string[] {
  if (configuredCount !== null && Number.isInteger(configuredCount) && configuredCount > 0) {
    const count = Math.min(configuredCount, 1024);
    const list: string[] = [];
    for (let i = 0; i < count; i++) list.push(`db${i}`);
    if (defaultDb >= count) list.push(`db${defaultDb}`);
    return list;
  }
  const indices = new Set<number>([0, ...keyspaceDbs]);
  if (defaultDb >= 0) indices.add(defaultDb);
  return [...indices].sort((a, b) => a - b).map(i => `db${i}`);
}
