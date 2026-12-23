import { redisError } from './redisErrors';

export const DEFAULT_REDIS_PORT = 6379;
export const DEFAULT_SENTINEL_PORT = 26379;

/** A Redis server address. */
export interface RedisNode {
  host: string;
  port: number;
}

/** Announced `host:port` → the address this machine reaches it at. */
export type RedisAddressMap = ReadonlyMap<string, RedisNode>;

const LIST_SEPARATOR = /[\s,;]+/;
const NOT_A_HOST = /[\s/@?#[\]]/;
/** `host:port` or `[ipv6]:port`: a bare IPv6 address (`fe80::1`) names no port. */
const NAMES_PORT = /^(?:\[[^\]]+\]|[^:]+):\d+$/;

/** `host:port`, `[ipv6]:port` or a bare host (which takes `defaultPort`). Null when it is not an address. */
export function parseRedisNode(raw: string, defaultPort: number): RedisNode | null {
  const text = raw.trim();
  if (!text) return null;
  const bracketed = text.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (bracketed) {
    return NOT_A_HOST.test(bracketed[1]) ? null : withPort(bracketed[1], bracketed[2], defaultPort);
  }
  // A URL (`http://h:1`), a login (`u@h`) or stray brackets are not an address.
  if (NOT_A_HOST.test(text)) return null;
  // More than one colon and no brackets: a bare IPv6 address, which cannot carry a port.
  if (text.split(':').length > 2) return { host: text, port: defaultPort };
  const [host, port] = text.split(':');
  if (!host) return null;
  return withPort(host, port, defaultPort);
}

function withPort(host: string, port: string | undefined, defaultPort: number): RedisNode | null {
  if (port === undefined) return { host, port: defaultPort };
  if (!/^\d+$/.test(port)) return null;
  const value = Number(port);
  return value >= 1 && value <= 65535 ? { host, port: value } : null;
}

/** The key an address map is looked up by. */
export function redisNodeKey(node: RedisNode): string {
  return node.host.includes(':') ? `[${node.host}]:${node.port}` : `${node.host}:${node.port}`;
}

/** Parses a list of sentinel nodes (`host:port` separated by commas, spaces or lines). Throws on an entry that is not an address. */
export function parseRedisNodeList(text: string | undefined, defaultPort: number): RedisNode[] {
  const nodes: RedisNode[] = [];
  for (const entry of (text ?? '').split(LIST_SEPARATOR)) {
    if (!entry) continue;
    const node = parseRedisNode(entry, defaultPort);
    if (!node) {
      throw redisError('REDIS_CONFIG', `"${entry}" is not a host:port address of a Sentinel node.`);
    }
    nodes.push(node);
  }
  return nodes;
}

/**
 * Parses an address map: `announced=reachable` pairs separated by commas or lines, each side `host:port`
 * (`->` works as well as `=`). Throws on a pair it cannot read, naming the pair.
 */
export function parseRedisAddressMap(text: string | undefined): RedisAddressMap {
  const map = new Map<string, RedisNode>();
  for (const line of (text ?? '').split(/[\n,;]+/)) {
    const pair = line.trim();
    if (!pair) continue;
    const [from, to, extra] = pair.split(/\s*(?:->|=)\s*/);
    // Both sides name their port: a mapping usually exists because the ports differ.
    const hasPort = (side: string | undefined): side is string => !!side && NAMES_PORT.test(side);
    const announced = hasPort(from) ? parseRedisNode(from, DEFAULT_REDIS_PORT) : null;
    const reachable = hasPort(to) ? parseRedisNode(to, DEFAULT_REDIS_PORT) : null;
    if (extra !== undefined || !announced || !reachable) {
      throw redisError(
        'REDIS_CONFIG',
        `Address map entry "${pair}" must be announced-host:port=reachable-host:port.`
      );
    }
    map.set(redisNodeKey(announced), reachable);
  }
  return map;
}

/** The address to dial for an announced node: its mapping, or the node itself when the map does not name it. */
export function mapRedisNode(node: RedisNode, map: RedisAddressMap): RedisNode {
  return map.get(redisNodeKey(node)) ?? node;
}
