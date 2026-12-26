// ──────────────────────────────────────────────
// Connect errors in words that say what to change. The code stays, so the connection test still names the failed step.
// ──────────────────────────────────────────────

import { errorCode } from '@shared/utils/errors';
import { normalizeRedisError, redisError } from './redisErrors';

const CLUSTER_DISABLED = /cluster support disabled/i;
const SENTINEL_NEEDS_PASSWORD = 'The Sentinel needs its own password.';

export function explainRedisConnectError(err: unknown, usesTls: boolean): Error {
  const normalized = normalizeRedisError(err);
  if (CLUSTER_DISABLED.test(normalized.message)) {
    return redisError(
      'REDIS_CONFIG',
      'This server is not part of a cluster. Choose the Standalone mode.'
    );
  }
  switch (errorCode(normalized)) {
    case 'NOAUTH':
      // A Sentinel's own refusal comes through here too, already explained.
      return normalized.message === SENTINEL_NEEDS_PASSWORD
        ? normalized
        : redisError('NOAUTH', 'This server needs a password.');
    case 'SOCKET_CLOSED_UNEXPECTEDLY':
      return usesTls
        ? normalized
        : redisError(
            'SOCKET_CLOSED_UNEXPECTEDLY',
            'The server closed the connection. If it expects TLS, turn TLS on.'
          );
    case 'CONNECTION_TIMEOUT':
      return usesTls
        ? redisError(
            'CONNECTION_TIMEOUT',
            'The server did not answer in time. If it does not use TLS, turn TLS off.'
          )
        : normalized;
    default:
      return normalized;
  }
}

/** A login the Sentinel refused: its user and password are not the server's. */
export function explainSentinelLoginError(err: unknown): Error {
  const normalized = normalizeRedisError(err);
  switch (errorCode(normalized)) {
    case 'NOAUTH':
      return redisError('NOAUTH', SENTINEL_NEEDS_PASSWORD);
    case 'WRONGPASS':
      return redisError('WRONGPASS', 'The Sentinel refused its user name or password.');
    default:
      return normalized;
  }
}

/** The connection test's note for Standalone mode on a server made for another mode (`redis_mode` of INFO). */
export function standaloneModeNote(redisMode: string | undefined): string | undefined {
  if (redisMode === 'cluster') {
    return 'This is one node of a cluster. Choose the Cluster mode to reach every key.';
  }
  if (redisMode === 'sentinel') {
    return 'This is a Sentinel, which holds no keys. Choose the Sentinel mode to reach its master.';
  }
  return undefined;
}
