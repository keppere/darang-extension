// ──────────────────────────────────────────────
// RedisAdapter.pubsub.ts — Pub/Sub streaming and control ops.
//
// Each Pub/Sub tab owns one dedicated subscriber client keyed by streamId (`openSubscriberClient`).
// Normal commands (`PUBLISH`, `PUBSUB CHANNELS`, `PUBSUB NUMSUB`) always run on the database's
// metadata client (`getMetadataClient`), never on a subscriber client.
// Driver rule 4: never call zero-arg `unsubscribe()` — always pass explicit channel/pattern lists
// and `destroy()` the subscriber client on close.
// ──────────────────────────────────────────────

import { DIALECT_OP_CANCELLED_CODE } from '@host/shared/dialects';
import type {
  DialectStreamCleanup,
  DialectStreamContext,
  DialectStreamSink
} from '@host/worker/dialect';
import { log as rootLog } from '@host/worker/log';
import { bestEffort, sleep } from '@shared/utils/async';
import {
  isRedisReadOnly,
  normalizeRedisError,
  REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES,
  redisError,
  type RedisCommandFlags,
  type RedisPubSubChannelInfo,
  type RedisPubSubChannelsRequest,
  type RedisPubSubChannelsResult,
  type RedisPubSubMessage,
  type RedisPubSubOpenRequest,
  type RedisPubSubPublishRequest,
  type RedisPubSubPublishResult,
  type RedisPubSubSubRequest,
  type RedisPubSubSubscriptions
} from '@ext/dialect-redis/shared';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisAdapterCore, RedisPubSubSession } from './RedisAdapter.core';
import { guardRedisCommands } from './redisGuard';
import { replyBytes, replyText, toRedisBytes } from './redisBytes';
import { sendBinarySafe } from './redisCommand';

const log = rootLog.child('redis-pubsub');

const CLOSE_UNSUBSCRIBE_TIMEOUT_MS = 1_000;
const NUMSUB_CHUNK_SIZE = 100;

function cancelledError(): Error {
  return Object.assign(new Error('Canceled.'), { code: DIALECT_OP_CANCELLED_CODE });
}

function cachedCommandInfo(adapter: RedisAdapterCore): ReadonlyMap<string, RedisCommandFlags> {
  const out = new Map<string, RedisCommandFlags>();
  for (const [key, value] of adapter.commandInfoCache) {
    if (value) out.set(key, value);
  }
  return out;
}

function buildPubSubMessage(
  channelBuf: Buffer,
  payloadBuf: Buffer,
  pattern?: RedisBytes
): { item: RedisPubSubMessage; byteSize: number } {
  const size = payloadBuf.byteLength;
  const truncated = size > REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES;
  const shown = truncated ? payloadBuf.subarray(0, REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES) : payloadBuf;
  const item: RedisPubSubMessage = {
    channel: toRedisBytes(channelBuf),
    ...(pattern ? { pattern } : {}),
    payload: toRedisBytes(shown, { truncated }),
    ...(truncated ? { truncated: true } : {}),
    size,
    receivedAt: Date.now()
  };
  const byteSize =
    channelBuf.byteLength + shown.byteLength + (pattern ? pattern.bytes.length : 0) + 64;
  return { item, byteSize };
}

function parseNumsubReply(reply: unknown, target: Map<string, number>): void {
  if (!Array.isArray(reply)) return;
  for (let i = 0; i + 1 < reply.length; i += 2) {
    const name = replyText(reply[i]);
    const count = Number.parseInt(replyText(reply[i + 1]), 10);
    target.set(name, Number.isFinite(count) ? count : 0);
  }
}

export interface RedisAdapterPubSubMixin {
  openPubSubStream(
    req: RedisPubSubOpenRequest,
    sink: DialectStreamSink<RedisPubSubMessage>,
    ctx: DialectStreamContext
  ): Promise<DialectStreamCleanup>;
  pubsubSubscribe(
    req: RedisPubSubSubRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubSubscriptions>;
  pubsubUnsubscribe(
    req: RedisPubSubSubRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubSubscriptions>;
  pubsubPublish(
    req: RedisPubSubPublishRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubPublishResult>;
  pubsubChannels(
    req: RedisPubSubChannelsRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubChannelsResult>;
}

/** Internal view of `RedisAdapterCore` protected members used by the mixin. */
type AdapterWithCore = RedisAdapterCore & {
  config: RedisAdapterCore['config'];
  pubsubSessions: Map<string, RedisPubSubSession>;
  pubsubFailovers: Map<string, (err: Error) => void>;
};

export const redisAdapterPubSubMixin: RedisAdapterPubSubMixin = {
  async openPubSubStream(
    this: AdapterWithCore,
    _req: RedisPubSubOpenRequest,
    sink: DialectStreamSink<RedisPubSubMessage>,
    ctx: DialectStreamContext
  ): Promise<DialectStreamCleanup> {
    if (ctx.signal.aborted) throw cancelledError();
    const { streamId } = ctx;
    const client = await this.openSubscriberClient(streamId);
    if (ctx.signal.aborted) {
      await this.closeSubscriberClient(streamId);
      throw cancelledError();
    }

    const session: RedisPubSubSession = {
      streamId,
      client,
      sink,
      channels: new Set(),
      patterns: new Set(),
      shardChannels: new Set(),
      closed: false
    };
    this.pubsubSessions.set(streamId, session);
    this.pubsubFailovers.set(streamId, err => {
      if (!session.closed) sink.fail(err);
    });

    client.on('error', err => {
      if (session.closed) return;
      log.debug('Redis Pub/Sub subscriber error', {
        connectionId: this.config?.id,
        streamId
      });
      sink.fail(normalizeRedisError(err));
    });

    log.debug('opened Redis Pub/Sub stream', {
      connectionId: this.config?.id,
      streamId
    });

    return async () => {
      if (session.closed) return;
      session.closed = true;
      this.pubsubSessions.delete(streamId);
      this.pubsubFailovers.delete(streamId);

      const channels = [...session.channels];
      const patterns = [...session.patterns];
      const shardChannels = [...session.shardChannels];
      session.channels.clear();
      session.patterns.clear();
      session.shardChannels.clear();

      if (
        client.isOpen &&
        (channels.length > 0 || patterns.length > 0 || shardChannels.length > 0)
      ) {
        // Driver rule 4: explicit channel/pattern lists only, bounded by a short timeout before destroy().
        const timeoutAc = new AbortController();
        const unsubWork = (async () => {
          if (channels.length > 0) {
            await bestEffort(
              () => client.unsubscribe(channels),
              'unsubscribe Redis channels on stream close',
              log
            );
          }
          if (patterns.length > 0) {
            await bestEffort(
              () => client.pUnsubscribe(patterns),
              'pUnsubscribe Redis patterns on stream close',
              log
            );
          }
          if (shardChannels.length > 0) {
            await bestEffort(
              () => client.sUnsubscribe(shardChannels),
              'sUnsubscribe Redis sharded channels on stream close',
              log
            );
          }
        })();
        await Promise.race([
          unsubWork,
          bestEffort(
            () => sleep(CLOSE_UNSUBSCRIBE_TIMEOUT_MS, timeoutAc.signal),
            'wait for unsubscribe timeout on stream close',
            log
          )
        ]);
        timeoutAc.abort();
      }

      await this.closeSubscriberClient(streamId);
      if (client.isOpen) {
        await bestEffort(() => client.destroy(), 'destroy Redis subscriber client', log);
      }
      log.debug('closed Redis Pub/Sub stream', {
        connectionId: this.config?.id,
        streamId,
        unsubscribedChannels: channels.length,
        unsubscribedPatterns: patterns.length
      });
    };
  },

  async pubsubSubscribe(
    this: AdapterWithCore,
    req: RedisPubSubSubRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubSubscriptions> {
    if (signal?.aborted) throw cancelledError();
    const session = this.pubsubSessions.get(req.streamId);
    if (!session || session.closed) {
      throw redisError('REDIS_PUBSUB_CLOSED', 'Pub/Sub stream is not active.');
    }

    const channels = req.channels ?? [];
    const patterns = req.patterns ?? [];
    const shardChannels = req.shardChannels ?? [];
    const guardCmds: string[][] = [];
    if (channels.length > 0) guardCmds.push(['SUBSCRIBE', ...channels]);
    if (patterns.length > 0) guardCmds.push(['PSUBSCRIBE', ...patterns]);
    if (shardChannels.length > 0) guardCmds.push(['SSUBSCRIBE', ...shardChannels]);
    guardRedisCommands(guardCmds, {
      readOnly: isRedisReadOnly(this.config ?? undefined),
      confirmDangerous: this.config?.redisOptions?.confirmDangerous !== false,
      commandInfo: cachedCommandInfo(this)
    });

    const newChannels = channels.filter(ch => !session.channels.has(ch));
    if (newChannels.length > 0) {
      try {
        await session.client.subscribe(
          newChannels,
          (message, channel) => {
            if (session.closed) return;
            const { item, byteSize } = buildPubSubMessage(replyBytes(channel), replyBytes(message));
            session.sink.push(item, byteSize);
          },
          true
        );
      } catch (err) {
        throw normalizeRedisError(err);
      }
      for (const ch of newChannels) session.channels.add(ch);
    }

    const newPatterns = patterns.filter(pat => !session.patterns.has(pat));
    if (newPatterns.length > 0) {
      for (const pattern of newPatterns) {
        if (signal?.aborted) throw cancelledError();
        const patternBytes = toRedisBytes(Buffer.from(pattern, 'utf8'));
        try {
          await session.client.pSubscribe(
            pattern,
            (message, channel) => {
              if (session.closed) return;
              const { item, byteSize } = buildPubSubMessage(
                replyBytes(channel),
                replyBytes(message),
                patternBytes
              );
              session.sink.push(item, byteSize);
            },
            true
          );
        } catch (err) {
          throw normalizeRedisError(err);
        }
        session.patterns.add(pattern);
      }
    }

    // Sharded channels one by one: in a cluster each may live on another master.
    for (const channel of shardChannels.filter(ch => !session.shardChannels.has(ch))) {
      if (signal?.aborted) throw cancelledError();
      try {
        await session.client.sSubscribe(
          channel,
          (message, from) => {
            if (session.closed) return;
            const { item, byteSize } = buildPubSubMessage(replyBytes(from), replyBytes(message));
            session.sink.push(item, byteSize);
          },
          true
        );
      } catch (err) {
        throw normalizeRedisError(err);
      }
      session.shardChannels.add(channel);
    }

    log.debug('subscribed Redis Pub/Sub targets', {
      connectionId: this.config?.id,
      streamId: req.streamId,
      channelCount: session.channels.size,
      patternCount: session.patterns.size
    });

    return {
      channels: [...session.channels],
      patterns: [...session.patterns],
      ...(session.shardChannels.size > 0 && { shardChannels: [...session.shardChannels] })
    };
  },

  async pubsubUnsubscribe(
    this: AdapterWithCore,
    req: RedisPubSubSubRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubSubscriptions> {
    if (signal?.aborted) throw cancelledError();
    const session = this.pubsubSessions.get(req.streamId);
    if (!session || session.closed) {
      throw redisError('REDIS_PUBSUB_CLOSED', 'Pub/Sub stream is not active.');
    }

    const toUnsubChannels = (req.channels ?? []).filter(ch => session.channels.has(ch));
    const toUnsubPatterns = (req.patterns ?? []).filter(pat => session.patterns.has(pat));
    const toUnsubShards = (req.shardChannels ?? []).filter(ch => session.shardChannels.has(ch));
    const guardCmds: string[][] = [];
    if (toUnsubChannels.length > 0) guardCmds.push(['UNSUBSCRIBE', ...toUnsubChannels]);
    if (toUnsubPatterns.length > 0) guardCmds.push(['PUNSUBSCRIBE', ...toUnsubPatterns]);
    if (toUnsubShards.length > 0) guardCmds.push(['SUNSUBSCRIBE', ...toUnsubShards]);
    if (guardCmds.length > 0) {
      guardRedisCommands(guardCmds, {
        readOnly: isRedisReadOnly(this.config ?? undefined),
        confirmDangerous: this.config?.redisOptions?.confirmDangerous !== false,
        commandInfo: cachedCommandInfo(this)
      });
    }

    // Driver rule 4: ALWAYS pass explicit lists, never zero-arg unsubscribe().
    if (toUnsubChannels.length > 0) {
      try {
        await session.client.unsubscribe(toUnsubChannels);
      } catch (err) {
        throw normalizeRedisError(err);
      }
      for (const ch of toUnsubChannels) session.channels.delete(ch);
    }

    if (toUnsubPatterns.length > 0) {
      try {
        await session.client.pUnsubscribe(toUnsubPatterns);
      } catch (err) {
        throw normalizeRedisError(err);
      }
      for (const pat of toUnsubPatterns) session.patterns.delete(pat);
    }

    for (const channel of toUnsubShards) {
      try {
        await session.client.sUnsubscribe(channel);
      } catch (err) {
        throw normalizeRedisError(err);
      }
      session.shardChannels.delete(channel);
    }

    log.debug('unsubscribed Redis Pub/Sub targets', {
      connectionId: this.config?.id,
      streamId: req.streamId,
      channelCount: session.channels.size,
      patternCount: session.patterns.size
    });

    return {
      channels: [...session.channels],
      patterns: [...session.patterns],
      ...(session.shardChannels.size > 0 && { shardChannels: [...session.shardChannels] })
    };
  },

  async pubsubPublish(
    this: AdapterWithCore,
    req: RedisPubSubPublishRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubPublishResult> {
    if (signal?.aborted) throw cancelledError();
    const command = req.sharded ? 'SPUBLISH' : 'PUBLISH';
    guardRedisCommands([[command, req.channel, '']], {
      readOnly: isRedisReadOnly(this.config ?? undefined),
      confirmDangerous: this.config?.redisOptions?.confirmDangerous !== false,
      commandInfo: cachedCommandInfo(this)
    });

    // Normal command: always runs on the database's metadata client, never a subscriber client.
    const client = await this.getMetadataClient(req.database);
    const channelBuf = Buffer.from(req.channel, 'utf8');
    const payloadBuf =
      req.payloadEncoding === 'base64'
        ? Buffer.from(req.payload, 'base64')
        : Buffer.from(req.payload, 'utf8');
    const reply = await sendBinarySafe(client, [command, channelBuf, payloadBuf]);
    const receivers = Number.parseInt(replyText(reply), 10);

    log.debug('published Redis Pub/Sub message', {
      connectionId: this.config?.id,
      database: req.database,
      payloadBytes: payloadBuf.byteLength,
      receivers: Number.isFinite(receivers) ? receivers : 0
    });

    return { receivers: Number.isFinite(receivers) ? receivers : 0 };
  },

  async pubsubChannels(
    this: AdapterWithCore,
    req: RedisPubSubChannelsRequest,
    signal?: AbortSignal
  ): Promise<RedisPubSubChannelsResult> {
    if (signal?.aborted) throw cancelledError();
    guardRedisCommands(
      [
        ['PUBSUB', 'CHANNELS'],
        ['PUBSUB', 'NUMSUB']
      ],
      {
        readOnly: isRedisReadOnly(this.config ?? undefined),
        confirmDangerous: this.config?.redisOptions?.confirmDangerous !== false,
        commandInfo: cachedCommandInfo(this)
      }
    );

    const client = await this.getMetadataClient(req.database);
    const listArgs: Array<string | Buffer> =
      req.pattern !== undefined
        ? ['PUBSUB', 'CHANNELS', Buffer.from(req.pattern, 'utf8')]
        : ['PUBSUB', 'CHANNELS'];
    const rawChannels = await sendBinarySafe(client, listArgs);

    const names = new Set<string>();
    if (Array.isArray(rawChannels)) {
      for (const entry of rawChannels) {
        names.add(replyText(entry));
      }
    }
    for (const extra of req.includeChannels ?? []) {
      names.add(extra);
    }

    const sorted = [...names].sort();
    const counts = new Map<string, number>();
    for (let i = 0; i < sorted.length; i += NUMSUB_CHUNK_SIZE) {
      if (signal?.aborted) throw cancelledError();
      const chunk = sorted.slice(i, i + NUMSUB_CHUNK_SIZE);
      const reply = await sendBinarySafe(client, [
        'PUBSUB',
        'NUMSUB',
        ...chunk.map(name => Buffer.from(name, 'utf8'))
      ]);
      parseNumsubReply(reply, counts);
    }

    const channels: RedisPubSubChannelInfo[] = sorted.map(name => ({
      name,
      subscribers: counts.get(name) ?? 0
    }));

    log.debug('listed Redis Pub/Sub channels', {
      connectionId: this.config?.id,
      database: req.database,
      count: channels.length
    });

    return { channels };
  }
};
