// ──────────────────────────────────────────────
// Renderer IPC and MessagePort handoff bridge for Redis Pub/Sub (R7 #483).
// ──────────────────────────────────────────────

import { extensionInvoke } from '@host/renderer/ipc';
import {
  isRedisPubSubPortHandoff,
  REDIS_PUBSUB_PORT_EVENT,
  type RedisPubSubChannelsResult,
  type RedisPubSubOpenResult,
  type RedisPubSubPublishResult,
  type RedisPubSubSubscriptions
} from '@ext/dialect-redis/shared';
import { createPortClaimer } from './portClaims';

/**
 * Claims the `MessagePort` posted by main for `requestId`. Returns immediately if the port
 * already landed, otherwise resolves as soon as it arrives or rejects on abort/timeout.
 */
export const claimPubSubPort = createPortClaimer(
  REDIS_PUBSUB_PORT_EVENT,
  isRedisPubSubPortHandoff,
  'Pub/Sub'
);

/** What to subscribe or unsubscribe: channels, patterns and sharded channels. */
export interface PubSubTargets {
  readonly channels?: readonly string[];
  readonly patterns?: readonly string[];
  readonly shardChannels?: readonly string[];
}

export const redisPubSubApi = {
  open: (
    connectionId: string,
    requestId: string,
    database: number
  ): Promise<RedisPubSubOpenResult> =>
    extensionInvoke('redis:pubsub-open', { connectionId, requestId, database }),
  close: (connectionId: string, streamId: string): Promise<void> =>
    extensionInvoke('redis:pubsub-close', { connectionId, streamId }),
  subscribe: (
    connectionId: string,
    streamId: string,
    targets: PubSubTargets
  ): Promise<RedisPubSubSubscriptions> =>
    extensionInvoke('redis:pubsub-subscribe', { connectionId, streamId, ...targets }),
  unsubscribe: (
    connectionId: string,
    streamId: string,
    targets: PubSubTargets
  ): Promise<RedisPubSubSubscriptions> =>
    extensionInvoke('redis:pubsub-unsubscribe', { connectionId, streamId, ...targets }),
  publish: (
    connectionId: string,
    database: number,
    channel: string,
    payload: string,
    sharded = false
  ): Promise<RedisPubSubPublishResult> =>
    extensionInvoke('redis:pubsub-publish', {
      connectionId,
      database,
      channel,
      payload,
      ...(sharded && { sharded: true })
    }),
  channels: (
    connectionId: string,
    database: number,
    pattern?: string
  ): Promise<RedisPubSubChannelsResult> =>
    extensionInvoke('redis:pubsub-channels', {
      connectionId,
      database,
      ...(pattern ? { pattern } : {})
    })
};
