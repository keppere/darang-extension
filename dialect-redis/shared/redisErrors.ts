import type { ConnectErrorContext } from '@host/shared/dialects/connectError';
import type { TestStepId } from '@shared/types/connectionTest.types';
import { errorCode, errorMessage } from '@shared/utils/errors';

const REDIS_ERROR_PREFIX =
  /^(NOAUTH|WRONGPASS|NOPERM|LOADING|READONLY|CROSSSLOT|WRONGTYPE|MOVED|ASK|CLUSTERDOWN|MASTERDOWN|BUSY|BUSYGROUP|NOGROUP|UNBLOCKED|NOPROTO|TRYAGAIN|EXECABORT|OOM|NOSCRIPT|ERR)\b/;

const INVALID_DB_INDEX = /^ERR\b.*(?:invalid DB index|DB index is out of range)/i;

const LOGIN_CODES = new Set(['NOAUTH', 'WRONGPASS', 'NOPERM']);
const CONNECT_CODES = new Set([
  'LOADING',
  'BUSY',
  'MASTERDOWN',
  'CLUSTERDOWN',
  'TRYAGAIN',
  'CONNECTION_TIMEOUT',
  'SOCKET_CLOSED_UNEXPECTEDLY',
  'REDIS_CONFIG',
  'REDIS_SENTINEL_MASTER'
]);
const DATABASE_CODES = new Set(['REDIS_INVALID_DB']);

/**
 * Extracts a machine-readable Redis error code from a `node-redis` `ErrorReply` message.
 * In `node-redis` v5, `SimpleError` and `BlobError` leave `err.code` undefined; the Redis
 * protocol token is the leading uppercase word of `err.message`.
 */
export function extractRedisErrorCode(message: string): string | undefined {
  const trimmed = message.trim();
  if (INVALID_DB_INDEX.test(trimmed)) return 'REDIS_INVALID_DB';
  const match = trimmed.match(REDIS_ERROR_PREFIX);
  return match?.[1];
}

/** Creates an Error tagged with a Redis error code so `worker.ts` forwards `errorCode` across IPC. */
export function redisError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/**
 * Normalizes any error thrown by `node-redis` so server `ErrorReply`s carry their leading
 * protocol token (`NOAUTH`, `WRONGPASS`, `NOPERM`, `LOADING`, …) on `err.code` while preserving
 * existing Node network/TLS error codes (`ECONNREFUSED`, `DEPTH_ZERO_SELF_SIGNED_CERT`, …).
 */
export function normalizeRedisError(err: unknown): Error {
  if (err instanceof Error) {
    const existing = errorCode(err);
    if (existing) return err;
    const derived = extractRedisErrorCode(err.message);
    if (derived) {
      return Object.assign(err, { code: derived });
    }
    if (err.constructor?.name === 'ConnectionTimeoutError') {
      return Object.assign(err, { code: 'CONNECTION_TIMEOUT' });
    }
    if (err.constructor?.name === 'SocketClosedUnexpectedlyError') {
      return Object.assign(err, { code: 'SOCKET_CLOSED_UNEXPECTEDLY' });
    }
    return err;
  }
  const message = errorMessage(err);
  const derived = extractRedisErrorCode(message);
  return derived ? redisError(derived, message) : new Error(message);
}

/** Maps normalized Redis connect errors to staged connection-test steps (`DialectCore.classifyConnectError`). */
export function classifyRedisConnectError({
  code,
  message
}: ConnectErrorContext): TestStepId | undefined {
  const resolvedCode = code ?? extractRedisErrorCode(message);
  if (resolvedCode === 'REDIS_SENTINEL_TUNNEL' || resolvedCode === 'REDIS_CLUSTER_TUNNEL') {
    return 'tunnel';
  }
  if (resolvedCode && LOGIN_CODES.has(resolvedCode)) return 'login';
  if (resolvedCode && DATABASE_CODES.has(resolvedCode)) return 'database';
  if (resolvedCode && CONNECT_CODES.has(resolvedCode)) return 'connect';
  if (INVALID_DB_INDEX.test(message.trim())) return 'database';
  return undefined;
}
