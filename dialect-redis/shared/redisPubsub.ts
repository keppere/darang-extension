// ──────────────────────────────────────────────
// Redis Pub/Sub data shapes, limits, main-side request checks and renderer-side
// port message validators.
// Process-neutral: no Node, Electron or React imports.
// ──────────────────────────────────────────────

import type {
  DialectStreamMessage,
  DialectStreamOpenResult,
  DialectStreamPortHandoff
} from '@host/shared/dialects';
import { isRecord } from '@shared/utils/guards';
import type { RedisBytes } from './redisKeys';

/** Extension port event carrying each Pub/Sub stream's transferred `MessagePort`. */
export const REDIS_PUBSUB_PORT_EVENT = 'redis:pubsub-port' as const;

/** Maximum logical database index (matches `shared/ops.ts`). */
export const REDIS_PUBSUB_MAX_DATABASE = 1_000_000;
/** Maximum combined channels + patterns per subscribe/unsubscribe call. */
export const REDIS_PUBSUB_MAX_TARGETS = 100;
/** Maximum UTF-8 byte length for a single channel name or pattern. */
export const REDIS_PUBSUB_MAX_TARGET_BYTES = 1024;
/** Maximum byte length for a published message payload (1 MiB). */
export const REDIS_PUBSUB_MAX_PAYLOAD_BYTES = 1024 * 1024;
/** Received payloads larger than 64 KiB are truncated for display while keeping full `size`. */
export const REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES = 64 * 1024;

const MAX_STREAM_ID_LENGTH = 128;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function decodedBase64ByteLength(encoded: string): number {
  if (encoded.length === 0) return 0;
  let padding = 0;
  if (encoded.endsWith('==')) padding = 2;
  else if (encoded.endsWith('=')) padding = 1;
  return (encoded.length * 3) / 4 - padding;
}

function invalidPubSub(what: string): Error {
  return Object.assign(new Error(`Invalid Redis request: ${what}.`), { code: 'EINVAL' });
}

function parseDatabase(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > REDIS_PUBSUB_MAX_DATABASE
  ) {
    throw invalidPubSub(`database must be an integer from 0 to ${REDIS_PUBSUB_MAX_DATABASE}`);
  }
  return value;
}

function parseStreamId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_STREAM_ID_LENGTH) {
    throw invalidPubSub(
      `streamId must be a non-empty string of at most ${MAX_STREAM_ID_LENGTH} characters`
    );
  }
  return value;
}

function parseTargetName(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidPubSub(`${what} must be a non-empty string`);
  }
  if (utf8ByteLength(value) > REDIS_PUBSUB_MAX_TARGET_BYTES) {
    throw invalidPubSub(`${what} must be at most ${REDIS_PUBSUB_MAX_TARGET_BYTES} bytes`);
  }
  return value;
}

function parseOptionalTargetList(value: unknown, what: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalidPubSub(`${what} must be an array of strings`);
  if (value.length > REDIS_PUBSUB_MAX_TARGETS) {
    throw invalidPubSub(`${what} must contain at most ${REDIS_PUBSUB_MAX_TARGETS} entries`);
  }
  return value.map(item => parseTargetName(item, what));
}

/** One received Pub/Sub message streamed from the worker to the window (binary-safe). */
export interface RedisPubSubMessage {
  readonly channel: RedisBytes;
  readonly pattern?: RedisBytes;
  readonly payload: RedisBytes;
  readonly truncated?: boolean;
  readonly size: number;
  readonly receivedAt: number;
}

export interface RedisPubSubOpenRequest {
  readonly database: number;
}

export type RedisPubSubOpenResult = DialectStreamOpenResult;

export interface RedisPubSubCloseRequest {
  readonly connectionId: string;
  readonly streamId: string;
}

export interface RedisPubSubSubRequest {
  readonly streamId: string;
  readonly channels?: readonly string[];
  readonly patterns?: readonly string[];
  /** Sharded channels (`SSUBSCRIBE`, Redis 7+): in a cluster, served by the master of the channel's slot (R9). */
  readonly shardChannels?: readonly string[];
}

export interface RedisPubSubSubscriptions {
  readonly channels: readonly string[];
  readonly patterns: readonly string[];
  readonly shardChannels?: readonly string[];
}

export interface RedisPubSubPublishRequest {
  readonly database: number;
  readonly channel: string;
  readonly payload: string;
  readonly payloadEncoding?: 'utf8' | 'base64';
  /** `SPUBLISH` to a sharded channel instead of `PUBLISH`. */
  readonly sharded?: boolean;
}

export interface RedisPubSubPublishResult {
  readonly receivers: number;
}

export interface RedisPubSubChannelsRequest {
  readonly database: number;
  readonly pattern?: string;
  readonly includeChannels?: readonly string[];
}

export interface RedisPubSubChannelInfo {
  readonly name: string;
  readonly subscribers: number;
}

export interface RedisPubSubChannelsResult {
  readonly channels: readonly RedisPubSubChannelInfo[];
}

export function parsePubSubOpenRequest(req: unknown): RedisPubSubOpenRequest {
  if (!isRecord(req)) throw invalidPubSub('the request must be an object');
  return { database: parseDatabase(req.database) };
}

export function parsePubSubCloseRequest(req: unknown): RedisPubSubCloseRequest {
  if (!isRecord(req)) throw invalidPubSub('the request must be an object');
  if (
    typeof req.connectionId !== 'string' ||
    req.connectionId.length === 0 ||
    req.connectionId.length > MAX_STREAM_ID_LENGTH
  ) {
    throw invalidPubSub('connectionId must be a non-empty string');
  }
  return {
    connectionId: req.connectionId,
    streamId: parseStreamId(req.streamId)
  };
}

export function parsePubSubSubRequest(req: unknown): RedisPubSubSubRequest {
  if (!isRecord(req)) throw invalidPubSub('the request must be an object');
  const streamId = parseStreamId(req.streamId);
  const channels = parseOptionalTargetList(req.channels, 'channel');
  const patterns = parseOptionalTargetList(req.patterns, 'pattern');
  const shardChannels = parseOptionalTargetList(req.shardChannels, 'sharded channel');
  const total = channels.length + patterns.length + shardChannels.length;
  if (total === 0) {
    throw invalidPubSub('at least one channel or pattern is required');
  }
  if (total > REDIS_PUBSUB_MAX_TARGETS) {
    throw invalidPubSub(
      `channels and patterns combined must be at most ${REDIS_PUBSUB_MAX_TARGETS}`
    );
  }
  return {
    streamId,
    ...(channels.length > 0 ? { channels } : {}),
    ...(patterns.length > 0 ? { patterns } : {}),
    ...(shardChannels.length > 0 ? { shardChannels } : {})
  };
}

export function parsePubSubPublishRequest(req: unknown): RedisPubSubPublishRequest {
  if (!isRecord(req)) throw invalidPubSub('the request must be an object');
  const database = parseDatabase(req.database);
  const channel = parseTargetName(req.channel, 'channel');
  if (typeof req.payload !== 'string') {
    throw invalidPubSub('payload must be a string');
  }
  const encoding = req.payloadEncoding ?? 'utf8';
  if (encoding !== 'utf8' && encoding !== 'base64') {
    throw invalidPubSub('payloadEncoding must be "utf8" or "base64"');
  }
  if (encoding === 'base64') {
    if (!BASE64_RE.test(req.payload)) {
      throw invalidPubSub('payload must be valid base64');
    }
    if (decodedBase64ByteLength(req.payload) > REDIS_PUBSUB_MAX_PAYLOAD_BYTES) {
      throw invalidPubSub(`payload must be at most ${REDIS_PUBSUB_MAX_PAYLOAD_BYTES} bytes`);
    }
  } else if (utf8ByteLength(req.payload) > REDIS_PUBSUB_MAX_PAYLOAD_BYTES) {
    throw invalidPubSub(`payload must be at most ${REDIS_PUBSUB_MAX_PAYLOAD_BYTES} bytes`);
  }
  if (req.sharded !== undefined && typeof req.sharded !== 'boolean') {
    throw invalidPubSub('sharded must be true or false');
  }
  return {
    database,
    channel,
    payload: req.payload,
    ...(req.payloadEncoding !== undefined ? { payloadEncoding: encoding } : {}),
    ...(req.sharded === true ? { sharded: true } : {})
  };
}

export function parsePubSubChannelsRequest(req: unknown): RedisPubSubChannelsRequest {
  if (!isRecord(req)) throw invalidPubSub('the request must be an object');
  const database = parseDatabase(req.database);
  let pattern: string | undefined;
  if (req.pattern !== undefined) {
    if (typeof req.pattern !== 'string') throw invalidPubSub('pattern must be a string');
    if (utf8ByteLength(req.pattern) > REDIS_PUBSUB_MAX_TARGET_BYTES) {
      throw invalidPubSub(`pattern must be at most ${REDIS_PUBSUB_MAX_TARGET_BYTES} bytes`);
    }
    if (req.pattern.length > 0) pattern = req.pattern;
  }
  const includeChannels = parseOptionalTargetList(req.includeChannels, 'channel');
  return {
    database,
    ...(pattern !== undefined ? { pattern } : {}),
    ...(includeChannels.length > 0 ? { includeChannels } : {})
  };
}

function isRedisBytes(value: unknown): value is RedisBytes {
  return (
    isRecord(value) &&
    typeof value.bytes === 'string' &&
    typeof value.display === 'string' &&
    typeof value.isUtf8 === 'boolean'
  );
}

export function isRedisPubSubMessage(value: unknown): value is RedisPubSubMessage {
  return (
    isRecord(value) &&
    isRedisBytes(value.channel) &&
    (value.pattern === undefined || isRedisBytes(value.pattern)) &&
    isRedisBytes(value.payload) &&
    (value.truncated === undefined || typeof value.truncated === 'boolean') &&
    typeof value.size === 'number' &&
    Number.isFinite(value.size) &&
    value.size >= 0 &&
    typeof value.receivedAt === 'number' &&
    Number.isFinite(value.receivedAt)
  );
}

/** Validates an untrusted `MessageEvent.data` payload received over the Pub/Sub MessagePort. */
export function isRedisPubSubStreamMessage(
  value: unknown
): value is DialectStreamMessage<RedisPubSubMessage> {
  if (!isRecord(value)) return false;
  if (value.kind === 'batch') {
    return (
      typeof value.seq === 'number' &&
      Number.isSafeInteger(value.seq) &&
      value.seq > 0 &&
      typeof value.dropped === 'number' &&
      Number.isSafeInteger(value.dropped) &&
      value.dropped >= 0 &&
      Array.isArray(value.items) &&
      value.items.every(isRedisPubSubMessage)
    );
  }
  if (value.kind === 'end') {
    return (
      (value.error === undefined || typeof value.error === 'string') &&
      (value.errorCode === undefined || typeof value.errorCode === 'string')
    );
  }
  return false;
}

/** Validates the port handoff payload posted by main on `redis:pubsub-port`. */
export function isRedisPubSubPortHandoff(value: unknown): value is DialectStreamPortHandoff {
  return (
    isRecord(value) &&
    typeof value.requestId === 'string' &&
    value.requestId.length > 0 &&
    typeof value.streamId === 'string' &&
    value.streamId.length > 0
  );
}
