// ──────────────────────────────────────────────
// Renderer IPC for the stream viewer's tools and its live tail port (R8 #484).
// ──────────────────────────────────────────────

import { extensionInvoke } from '@host/renderer/ipc';
import type { DialectStreamOpenResult } from '@host/shared/dialects';
import {
  isRedisStreamPortHandoff,
  REDIS_STREAM_PORT_EVENT,
  type RedisStreamAction,
  type RedisStreamActionResult,
  type RedisStreamConsumerInfo,
  type RedisStreamOverview,
  type RedisStreamPendingPage
} from '@ext/dialect-redis/shared/redisStreams';
import { createPortClaimer } from './portClaims';

export const claimStreamTailPort = createPortClaimer(
  REDIS_STREAM_PORT_EVENT,
  isRedisStreamPortHandoff,
  'stream tail'
);

/** Which stream: its connection, database and key bytes (base64). */
export interface RedisStreamTarget {
  readonly connectionId: string;
  readonly database: number;
  readonly key: string;
}

export interface RedisPendingQuery {
  readonly group: string;
  readonly count: number;
  readonly after?: string;
  readonly consumer?: string;
  readonly minIdleMs?: number;
}

export const redisStreamsApi = {
  info: (t: RedisStreamTarget): Promise<RedisStreamOverview> =>
    extensionInvoke('redis:stream-info', { ...t }),
  consumers: (t: RedisStreamTarget, group: string): Promise<RedisStreamConsumerInfo[]> =>
    extensionInvoke('redis:stream-consumers', { ...t, group }),
  pending: (t: RedisStreamTarget, query: RedisPendingQuery): Promise<RedisStreamPendingPage> =>
    extensionInvoke('redis:stream-pending', { ...t, ...query }),
  action: (t: RedisStreamTarget, action: RedisStreamAction): Promise<RedisStreamActionResult> =>
    extensionInvoke('redis:stream-action', { ...t, action }),
  openTail: (
    t: RedisStreamTarget,
    requestId: string,
    from: string
  ): Promise<DialectStreamOpenResult> =>
    extensionInvoke('redis:stream-tail-open', { ...t, requestId, from }),
  closeTail: (connectionId: string, streamId: string): Promise<void> =>
    extensionInvoke('redis:stream-tail-close', { connectionId, streamId })
};
