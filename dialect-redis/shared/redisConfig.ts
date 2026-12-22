import type { ConnectionConfig } from '@shared/types/connection.types';
import { cleanObject } from '@shared/utils/cleanObject';
import { DEFAULT_REDIS_PORT, DEFAULT_SENTINEL_PORT } from './redisNodes';

export type RedisConnectionMode = 'standalone' | 'sentinel' | 'cluster';

export const DEFAULT_REDIS_KEY_DELIMITER = ':';
export const MAX_REDIS_KEY_DELIMITER_LENGTH = 8;

/**
 * Redis connection settings beyond host and login. The whole object is sealed with the rest of the connection
 * (`SealedConnectionStore` seals every config field but id, name and dialect), so `sentinelPassword` is a credential
 * like `password`.
 */
export interface RedisOptions {
  /** Absent means standalone. */
  mode?: RedisConnectionMode;
  /** Sentinel: the monitored master's name (`sentinel monitor <name> …`). */
  sentinelMasterName?: string;
  /** Sentinel: more sentinel nodes besides Host and Port, as `host:port` separated by commas, spaces or lines. */
  sentinelNodes?: string;
  /** Sentinel: ACL user for the sentinel nodes, when they have their own. */
  sentinelUser?: string;
  /** Sentinel: password for the sentinel nodes (`requirepass` in sentinel.conf), when they have their own. */
  sentinelPassword?: string;
  /** Cluster: more seed nodes besides Host and Port, as `host:port` separated by commas, spaces or lines. */
  clusterNodes?: string;
  /** Announced address → reachable address, one `host:port=host:port` pair per line or comma (Docker, NAT). */
  addressMap?: string;
  /** When true, only read-only commands and read-only dialect ops are allowed on this connection. */
  readOnly?: boolean;
  /** When true (the default; absent means true), confirm-list commands require user confirmation. */
  confirmDangerous?: boolean;
  /** Key browser folder delimiter (1-8 chars; absent means `:`). */
  keyDelimiter?: string;
}

declare module '@shared/types/connection.types' {
  interface ConnectionConfig {
    /** Redis only: connection mode, Sentinel settings, address map, and safety switches. */
    redisOptions?: RedisOptions;
  }
}

declare module '@host/shared/dialects/core' {
  interface ParsedConnectionInfo {
    /** Redis only: what a `redis+sentinel://` URI names (mode, master, the other sentinel nodes). */
    redisOptions?: RedisOptions;
  }
}

/** The connection mode a config asks for. */
export function redisConnectionMode(
  config: Pick<ConnectionConfig, 'redisOptions'>
): RedisConnectionMode {
  const mode = config.redisOptions?.mode;
  return mode === 'sentinel' || mode === 'cluster' ? mode : 'standalone';
}

/** True when the connection is configured as read-only (default false). */
export function isRedisReadOnly(config?: Pick<ConnectionConfig, 'redisOptions'>): boolean {
  return config?.redisOptions?.readOnly === true;
}

/** True when confirm-list commands require user confirmation (default true when absent). */
export function redisConfirmDangerous(config?: Pick<ConnectionConfig, 'redisOptions'>): boolean {
  return config?.redisOptions?.confirmDangerous !== false;
}

/**
 * Sanitizes a key-browser delimiter: empty returns undefined (meaning default `:`), longer strings are truncated to
 * `MAX_REDIS_KEY_DELIMITER_LENGTH`, and the default `:` itself is dropped so saved configs stay minimal.
 * Whitespace delimiters (e.g. a single space) are kept as entered.
 */
export function sanitizeRedisKeyDelimiter(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const bounded = raw.slice(0, MAX_REDIS_KEY_DELIMITER_LENGTH);
  return bounded === DEFAULT_REDIS_KEY_DELIMITER ? undefined : bounded;
}

/** Effective key-browser delimiter for a connection (`:` when unset). */
export function redisKeyDelimiter(config?: Pick<ConnectionConfig, 'redisOptions'>): string {
  return (
    sanitizeRedisKeyDelimiter(config?.redisOptions?.keyDelimiter) ?? DEFAULT_REDIS_KEY_DELIMITER
  );
}

function defaultPortFor(mode: RedisConnectionMode): number {
  return mode === 'sentinel' ? DEFAULT_SENTINEL_PORT : DEFAULT_REDIS_PORT;
}

/** The form's change for choosing a mode: the port follows when it was the other mode's default (or empty). */
export function redisModePatch(
  draft: Pick<ConnectionConfig, 'port' | 'redisOptions'>,
  mode: RedisConnectionMode
): Pick<ConnectionConfig, 'redisOptions'> & Partial<Pick<ConnectionConfig, 'port'>> {
  const from = defaultPortFor(redisConnectionMode(draft));
  const to = defaultPortFor(mode);
  return {
    redisOptions: { ...draft.redisOptions, mode },
    ...(draft.port === from || !draft.port ? { port: to } : {})
  };
}

/**
 * The `redisOptions` to save for a draft: Sentinel fields only in Sentinel mode, seed nodes only in Cluster mode, the
 * address map in either, trimmed, empty ones dropped; non-default safety flags (`readOnly: true`,
 * `confirmDangerous: false`) survive in every mode.
 */
export function sanitizeRedisNetworkOptions(
  draft: Partial<ConnectionConfig>
): Partial<ConnectionConfig> {
  const options = draft.redisOptions;
  if (!options) return { redisOptions: undefined };
  const keyDelimiter = sanitizeRedisKeyDelimiter(options.keyDelimiter);
  const shared: Partial<RedisOptions> = {
    ...(options.readOnly === true ? { readOnly: true } : {}),
    ...(options.confirmDangerous === false ? { confirmDangerous: false } : {}),
    ...(keyDelimiter !== undefined ? { keyDelimiter } : {})
  };
  const mode = redisConnectionMode(draft);
  if (mode === 'cluster') {
    return {
      redisOptions: cleanObject<RedisOptions>({
        mode: 'cluster',
        clusterNodes: options.clusterNodes?.trim(),
        addressMap: options.addressMap?.trim(),
        ...shared
      })
    };
  }
  if (mode !== 'sentinel') {
    return { redisOptions: cleanObject<RedisOptions>(shared) };
  }
  return {
    redisOptions: cleanObject<RedisOptions>({
      mode: 'sentinel',
      sentinelMasterName: options.sentinelMasterName?.trim(),
      sentinelNodes: options.sentinelNodes?.trim(),
      sentinelUser: options.sentinelUser?.trim(),
      // A password is kept exactly as typed.
      sentinelPassword: options.sentinelPassword,
      addressMap: options.addressMap?.trim(),
      ...shared
    })
  };
}
