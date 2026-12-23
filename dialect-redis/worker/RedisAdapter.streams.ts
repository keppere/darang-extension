// ──────────────────────────────────────────────
// RedisAdapter — the stream viewer's tools: XINFO STREAM and groups,
// XINFO CONSUMERS and XPENDING read on the database's metadata client; XACK, XCLAIM, XAUTOCLAIM, XGROUP and XTRIM are
// declared writes (`worker/ops.ts`) and pass the D5 guard. The live tail runs `XREAD BLOCK` in a loop on its own leased
// client (D3a), which its cleanup destroys, so a closed tab never leaves a blocked connection behind.
// ──────────────────────────────────────────────

import { DIALECT_OP_CANCELLED_CODE } from '@host/shared/dialects';
import type {
  DialectStreamCleanup,
  DialectStreamContext,
  DialectStreamSink
} from '@host/worker/dialect';
import { log as rootLog } from '@host/worker/log';
import { bestEffort } from '@shared/utils/async';
import { errorCode } from '@shared/utils/errors';
import { isRedisReadOnly, normalizeRedisError, redisError } from '@ext/dialect-redis/shared';
import type {
  RedisStreamActionRequest,
  RedisStreamActionResult,
  RedisStreamConsumerInfo,
  RedisStreamGroupRequest,
  RedisStreamOverview,
  RedisStreamPendingPage,
  RedisStreamPendingRequest,
  RedisStreamTailEntry,
  RedisStreamTailOpenRequest
} from '@ext/dialect-redis/shared/redisStreams';
import type { RedisKeyRequest } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisAdapterCore } from './RedisAdapter.core';
import { fromBase64Key, replyText } from './redisBytes';
import { sendBinarySafe } from './redisCommand';
import { guardArgs } from './redisEditPlan';
import { guardRedisCommands } from './redisGuard';
import {
  pendingPageCommand,
  readAutoclaim,
  readClaimedIds,
  readNewestId,
  readPendingEntries,
  readPendingSummary,
  readStreamConsumers,
  readStreamGroups,
  readStreamInfo,
  readTailEntries,
  streamActionCommand,
  type RedisStreamArg
} from './redisStreamCommands';

const log = rootLog.child('redis-streams');

/** How long one `XREAD` blocks before the tail loop looks at its stop flag again. */
export const REDIS_STREAM_TAIL_BLOCK_MS = 2_000;
/** Most entries one `XREAD` returns. */
export const REDIS_STREAM_TAIL_COUNT = 200;

function cancelledError(): Error {
  return Object.assign(new Error('Canceled.'), { code: DIALECT_OP_CANCELLED_CODE });
}

/** Clearer words for the replies the tools meet most; anything else keeps the server's own message. */
function streamError(err: unknown): Error {
  const normalized = normalizeRedisError(err);
  switch (errorCode(normalized)) {
    case 'NOGROUP':
      return redisError(
        'NOGROUP',
        'That consumer group or stream no longer exists. Reload the key.'
      );
    case 'BUSYGROUP':
      return redisError('BUSYGROUP', 'A consumer group with that name already exists.');
    case 'WRONGTYPE':
      return redisError('WRONGTYPE', 'This key is no longer a stream. Reload the key.');
    default:
      return normalized;
  }
}

async function send(
  client: Parameters<typeof sendBinarySafe>[0],
  command: readonly RedisStreamArg[]
): Promise<unknown> {
  try {
    return await sendBinarySafe(client, command);
  } catch (err) {
    throw streamError(err);
  }
}

export interface RedisAdapterStreamsMixin {
  streamInfo(req: RedisKeyRequest, signal: AbortSignal): Promise<RedisStreamOverview>;
  streamConsumers(
    req: RedisStreamGroupRequest,
    signal: AbortSignal
  ): Promise<RedisStreamConsumerInfo[]>;
  streamPending(
    req: RedisStreamPendingRequest,
    signal: AbortSignal
  ): Promise<RedisStreamPendingPage>;
  streamAction(
    req: RedisStreamActionRequest,
    signal: AbortSignal
  ): Promise<RedisStreamActionResult>;
  openStreamTail(
    req: RedisStreamTailOpenRequest,
    sink: DialectStreamSink<RedisStreamTailEntry>,
    ctx: DialectStreamContext
  ): Promise<DialectStreamCleanup>;
}

type StreamsThis = RedisAdapterCore & { config: RedisAdapterCore['config'] };

export const redisAdapterStreamsMixin: RedisAdapterStreamsMixin & ThisType<StreamsThis> = {
  async streamInfo(req, signal) {
    const key = fromBase64Key(req.key);
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const info = readStreamInfo(await send(client, ['XINFO', 'STREAM', key]));
    signal.throwIfAborted();
    const groups = readStreamGroups(await send(client, ['XINFO', 'GROUPS', key]));
    return { info, groups };
  },

  async streamConsumers(req, signal) {
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    return readStreamConsumers(
      await send(client, ['XINFO', 'CONSUMERS', fromBase64Key(req.key), fromBase64Key(req.group)])
    );
  },

  async streamPending(req, signal) {
    const key = fromBase64Key(req.key);
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const summary = readPendingSummary(
      await send(client, ['XPENDING', key, fromBase64Key(req.group)])
    );
    signal.throwIfAborted();
    const entries = readPendingEntries(await send(client, pendingPageCommand(key, req.group, req)));
    const last = entries.at(-1);
    return {
      ...summary,
      entries,
      nextAfter: entries.length === req.count && last ? last.id : null
    };
  },

  async streamAction(req, signal) {
    const key = fromBase64Key(req.key);
    const command = streamActionCommand(key, req.action);
    // D5: the worker host already refuses a write op on a read-only connection; the guard says which command.
    // Destroying a group and trimming ask in the UI, as deleting a key does.
    guardRedisCommands(guardArgs([command]), {
      readOnly: isRedisReadOnly(this.config ?? undefined),
      confirmDangerous: false
    });
    const client = await this.getMetadataClient(req.database);
    signal.throwIfAborted();
    const reply = await send(client, command);
    log.debug('stream action ran', { connectionId: this.config?.id, action: req.action.kind });
    switch (req.action.kind) {
      case 'claim': {
        const ids = readClaimedIds(reply);
        return { count: String(ids.length), ids };
      }
      case 'autoclaim': {
        const { nextStart, ids } = readAutoclaim(reply);
        return { count: String(ids.length), ids, nextStart };
      }
      case 'groupSetId':
        return { count: '1' };
      default:
        return { count: replyText(reply) };
    }
  },

  async openStreamTail(req, sink, ctx) {
    if (ctx.signal.aborted) throw cancelledError();
    const key = fromBase64Key(req.key);
    const client = await this.acquireEditClient(req.database);
    let last: string;
    try {
      last =
        req.from === '$'
          ? readNewestId(await send(client, ['XREVRANGE', key, '+', '-', 'COUNT', '1']))
          : req.from;
    } catch (err) {
      await this.releaseEditClient(client);
      throw err;
    }
    if (ctx.signal.aborted) {
      await this.releaseEditClient(client);
      throw cancelledError();
    }

    let stopped = false;
    const loop = (async () => {
      // `$` is resolved once to the newest id, then every read continues after the last id seen, so nothing added
      // between two reads is missed.
      while (!stopped && !ctx.signal.aborted) {
        let reply: unknown;
        try {
          reply = await sendBinarySafe(client, [
            'XREAD',
            'COUNT',
            String(REDIS_STREAM_TAIL_COUNT),
            'BLOCK',
            String(REDIS_STREAM_TAIL_BLOCK_MS),
            'STREAMS',
            key,
            last
          ]);
        } catch (err) {
          if (!stopped && !ctx.signal.aborted) sink.fail(streamError(err));
          return;
        }
        if (stopped) return;
        const { entries, byteSizes } = readTailEntries(reply);
        entries.forEach((entry, i) => sink.push(entry, byteSizes[i] ?? 64));
        const newest = entries.at(-1);
        if (newest) last = newest.id;
      }
    })();

    log.debug('opened Redis stream tail', {
      connectionId: this.config?.id,
      streamId: ctx.streamId
    });

    return async () => {
      if (stopped) return;
      stopped = true;
      // Destroy first: a graceful close would wait for the blocked XREAD to time out.
      if (client.isOpen)
        bestEffort(() => client.destroy(), 'destroy Redis stream tail client', log);
      await this.releaseEditClient(client);
      await loop;
      log.debug('closed Redis stream tail', {
        connectionId: this.config?.id,
        streamId: ctx.streamId
      });
    };
  }
};
