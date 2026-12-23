import * as fs from 'node:fs';
import { isIP } from 'node:net';
import type { ConnectionOptions as TlsConnectionOptions } from 'node:tls';
import type { RedisClientOptions } from 'redis';
import type { ConnectionConfig, SslConfig } from '@shared/types/connection.types';
import { parseRedisDbIndex } from '@ext/dialect-redis/shared';

export type RedisTlsMode = SslConfig['mode'];

/** The host to dial: trimmed, a bracketed IPv6 address (`[::1]`) unwrapped, `127.0.0.1` when empty. */
export function redisHost(config: Pick<ConnectionConfig, 'host'>): string {
  return config.host.trim().replace(/^\[(.*)\]$/, '$1') || '127.0.0.1';
}

export interface BuildRedisOptionsParams {
  resp: 2 | 3;
  readFile?: (filePath: string) => Buffer;
}

/**
 * Resolves the effective TLS mode for a Redis connection.
 * When legacy `ssl: true` is set without `sslConfig`, certificate verification stays ON by default
 * (`verify-full`), matching Redis v1 security policy.
 */
export function resolveRedisTlsMode(config: ConnectionConfig): RedisTlsMode {
  if (config.sslConfig?.mode) return config.sslConfig.mode;
  return config.ssl ? 'verify-full' : 'disable';
}

function buildTlsSocketOptions(
  config: ConnectionConfig,
  tlsMode: Exclude<RedisTlsMode, 'disable'>,
  connectTimeout: number,
  readFile: (filePath: string) => Buffer
): NonNullable<RedisClientOptions['socket']> {
  const ssl = config.sslConfig;
  const sniHost = config.tlsServername?.trim() || redisHost(config);
  const tlsOpts: TlsConnectionOptions & {
    tls: true;
    connectTimeout: number;
    reconnectStrategy: false;
  } = {
    tls: true,
    connectTimeout,
    reconnectStrategy: false,
    rejectUnauthorized: tlsMode !== 'require'
  };

  if (config.tunnelSocketPath) {
    // node-redis passes socket options straight to tls.connect(), which supports `path` + `servername`
    // for TLS over a Unix socket / named pipe SSH tunnel.
    tlsOpts.path = config.tunnelSocketPath;
  } else {
    tlsOpts.host = redisHost(config);
    tlsOpts.port = config.port || 6379;
  }

  if (tlsMode === 'verify-ca') {
    tlsOpts.checkServerIdentity = () => undefined;
  } else if (tlsMode === 'verify-full' && sniHost && isIP(sniHost) === 0) {
    tlsOpts.servername = sniHost;
  }

  if ((tlsMode === 'verify-ca' || tlsMode === 'verify-full') && ssl?.caCertPath) {
    tlsOpts.ca = readFile(ssl.caCertPath);
  }
  if (ssl?.clientCertPath) {
    tlsOpts.cert = readFile(ssl.clientCertPath);
  }
  if (ssl?.clientKeyPath) {
    tlsOpts.key = readFile(ssl.clientKeyPath);
  }

  return tlsOpts;
}

/** Builds standalone `node-redis` v5 `createClient` options from a Darang `ConnectionConfig`. */
export function buildRedisClientOptions(
  config: ConnectionConfig,
  password: string,
  { resp, readFile = p => fs.readFileSync(p) }: BuildRedisOptionsParams
): RedisClientOptions {
  const database = parseRedisDbIndex(config.database);
  const connectTimeout = Math.max(1, config.connectTimeoutSec ?? 10) * 1000;
  const tlsMode = resolveRedisTlsMode(config);

  const socket: NonNullable<RedisClientOptions['socket']> =
    tlsMode !== 'disable'
      ? buildTlsSocketOptions(config, tlsMode, connectTimeout, readFile)
      : config.tunnelSocketPath
        ? {
            tls: false,
            path: config.tunnelSocketPath,
            connectTimeout,
            reconnectStrategy: false
          }
        : {
            tls: false,
            host: redisHost(config),
            port: config.port || 6379,
            connectTimeout,
            reconnectStrategy: false
          };

  const username = config.user?.trim() || undefined;
  const options: RedisClientOptions = {
    RESP: resp,
    ...(resp === 3 ? { unstableResp3: true } : {}),
    database,
    socket,
    ...(username ? { username } : {}),
    ...(password ? { password } : {})
  };

  return options;
}
