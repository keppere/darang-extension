// ──────────────────────────────────────────────
// Pure reducer and display helpers for the Redis Pub/Sub message log (R7 #483).
// Capped at 2 000 entries (oldest dropped, counting both worker and UI drops).
// ──────────────────────────────────────────────

import type { RedisPubSubMessage } from '@ext/dialect-redis/shared';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';

export const PUBSUB_LOG_CAP = 2_000;

export interface PubSubLogEntry {
  readonly id: number;
  readonly channel: RedisBytes;
  readonly pattern?: RedisBytes;
  readonly payload: RedisBytes;
  readonly truncated?: boolean;
  readonly size: number;
  readonly receivedAt: number;
}

export type PubSubStreamStatus = 'connecting' | 'open' | 'closed' | 'error';

export interface PubSubLogState {
  readonly entries: readonly PubSubLogEntry[];
  readonly nextId: number;
  readonly dropped: number;
  readonly paused: boolean;
  readonly skippedWhilePaused: number;
  readonly totalReceived: number;
  readonly channels: readonly string[];
  readonly patterns: readonly string[];
  /** Sharded channels (`SSUBSCRIBE`). */
  readonly shardChannels: readonly string[];
  readonly status: PubSubStreamStatus;
  readonly streamId?: string;
  readonly error?: string;
}

export type PubSubLogAction =
  | { readonly type: 'connecting' }
  | { readonly type: 'opened'; readonly streamId: string }
  | {
      readonly type: 'batch';
      readonly items: readonly RedisPubSubMessage[];
      readonly dropped: number;
    }
  | {
      readonly type: 'subscriptions';
      readonly channels: readonly string[];
      readonly patterns: readonly string[];
      readonly shardChannels?: readonly string[];
    }
  | { readonly type: 'togglePause' }
  | { readonly type: 'clear' }
  | { readonly type: 'ended'; readonly error?: string };

export const INITIAL_PUBSUB_LOG_STATE: PubSubLogState = {
  entries: [],
  nextId: 1,
  dropped: 0,
  paused: false,
  skippedWhilePaused: 0,
  totalReceived: 0,
  channels: [],
  patterns: [],
  shardChannels: [],
  status: 'connecting'
};

export function pubsubLogReducer(state: PubSubLogState, action: PubSubLogAction): PubSubLogState {
  switch (action.type) {
    case 'connecting':
      return {
        ...state,
        status: 'connecting',
        streamId: undefined,
        error: undefined,
        channels: [],
        patterns: []
      };

    case 'opened':
      return {
        ...state,
        status: 'open',
        streamId: action.streamId,
        error: undefined
      };

    case 'batch': {
      const incomingCount = action.items.length;
      const workerDropped = Math.max(0, action.dropped);
      if (state.paused) {
        return {
          ...state,
          dropped: state.dropped + workerDropped,
          skippedWhilePaused: state.skippedWhilePaused + incomingCount,
          totalReceived: state.totalReceived + incomingCount
        };
      }

      if (incomingCount === 0) {
        return workerDropped > 0 ? { ...state, dropped: state.dropped + workerDropped } : state;
      }

      let id = state.nextId;
      const appended: PubSubLogEntry[] = action.items.map(item => ({
        id: id++,
        channel: item.channel,
        ...(item.pattern ? { pattern: item.pattern } : {}),
        payload: item.payload,
        ...(item.truncated ? { truncated: true } : {}),
        size: item.size,
        receivedAt: item.receivedAt
      }));

      const combined = [...state.entries, ...appended];
      const overflow = Math.max(0, combined.length - PUBSUB_LOG_CAP);
      const entries = overflow > 0 ? combined.slice(overflow) : combined;

      return {
        ...state,
        entries,
        nextId: id,
        dropped: state.dropped + workerDropped + overflow,
        totalReceived: state.totalReceived + incomingCount
      };
    }

    case 'subscriptions':
      return {
        ...state,
        channels: [...action.channels],
        patterns: [...action.patterns],
        shardChannels: [...(action.shardChannels ?? [])]
      };

    case 'togglePause':
      return {
        ...state,
        paused: !state.paused
      };

    case 'clear':
      return {
        ...state,
        entries: [],
        dropped: 0,
        skippedWhilePaused: 0
      };

    case 'ended':
      return {
        ...state,
        status: action.error ? 'error' : 'closed',
        streamId: undefined,
        error: action.error
      };

    default:
      return action satisfies never;
  }
}

/** Formats base64-encoded bytes as space-separated hex octets for binary payload display. */
export function formatBase64AsHex(base64: string, maxBytes = 256): string {
  if (!base64) return '';
  let binary: string;
  try {
    binary = globalThis.atob(base64);
  } catch {
    return '';
  }
  const limit = Math.min(binary.length, maxBytes);
  const parts: string[] = [];
  for (let i = 0; i < limit; i++) {
    parts.push(binary.charCodeAt(i).toString(16).padStart(2, '0'));
  }
  return binary.length > maxBytes ? `${parts.join(' ')} …` : parts.join(' ');
}

export function formatPubSubTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${h}:${m}:${s}.${ms}`;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
