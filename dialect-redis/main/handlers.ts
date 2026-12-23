// ──────────────────────────────────────────────
// The pack's IPC handlers: each validates its request and runs the matching dialect
// op in the connection's worker through `ctx.dialects.callOp`, which refuses a connection that is not Redis. A call the
// window gave a `requestId` can be cancelled with `redis:cancel` for the same connection.
// ──────────────────────────────────────────────

import type { MainContext } from '@host/main/lifecycle';
import type {
  DialectOpName,
  DialectOpRequest,
  DialectOpResult,
  DialectStreamOpenResult,
  DialectStreamRequest
} from '@host/shared/dialects';
import { isRecord } from '@shared/utils/guards';
import {
  invalidRedisRequest,
  parseKeyRequest,
  parseKeyTypesRequest,
  parseReadValueRequest,
  parseScanRequest
} from '@ext/dialect-redis/shared/ops';
import {
  parsePubSubChannelsRequest,
  parsePubSubCloseRequest,
  parsePubSubOpenRequest,
  parsePubSubPublishRequest,
  parsePubSubSubRequest,
  REDIS_PUBSUB_PORT_EVENT
} from '@ext/dialect-redis/shared/redisPubsub';
import type { RedisCallTarget, RedisCancelRequest } from '@ext/dialect-redis/shared/ipc';
import {
  parseCreateKeyRequest,
  parseEditValueRequest,
  parseRenameKeyRequest,
  parseSetTtlRequest
} from '@ext/dialect-redis/shared/redisEdits';
import {
  parseStreamActionRequest,
  parseStreamGroupRequest,
  parseStreamPendingRequest,
  parseStreamTailCloseRequest,
  parseStreamTailOpenRequest,
  REDIS_STREAM_PORT_EVENT
} from '@ext/dialect-redis/shared/redisStreams';

import {
  parseJsonDelRequest,
  parseJsonPathRequest,
  parseJsonSetRequest,
  parseSearchIndexRequest,
  parseSearchListRequest,
  parseSearchQueryRequest
} from '@ext/dialect-redis/shared/redisModules';

const MAX_ID_LENGTH = 128;

function shortId(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_ID_LENGTH) {
    throw invalidRedisRequest(
      `${what} must be a non-empty string of at most ${MAX_ID_LENGTH} characters`
    );
  }
  return value;
}

function callTarget(req: unknown): RedisCallTarget {
  if (!isRecord(req)) throw invalidRedisRequest('the request must be an object');
  return {
    connectionId: shortId(req.connectionId, 'connectionId'),
    ...(req.requestId !== undefined && { requestId: shortId(req.requestId, 'requestId') })
  };
}

function cancelTarget(req: unknown): RedisCancelRequest {
  if (!isRecord(req)) throw invalidRedisRequest('the request must be an object');
  return {
    connectionId: shortId(req.connectionId, 'connectionId'),
    requestId: shortId(req.requestId, 'requestId')
  };
}

/** A running call's key: request ids are the window's own, so two connections may use the same one. */
const runningKey = (connectionId: string, requestId: string) => `${connectionId}\0${requestId}`;

export function registerRedisHandlers(ctx: MainContext): void {
  const running = new Map<string, AbortController>();

  async function run<K extends DialectOpName>(
    target: RedisCallTarget,
    op: K,
    req: DialectOpRequest<K>
  ): Promise<DialectOpResult<K>> {
    const { connectionId, requestId } = target;
    if (requestId === undefined) return ctx.dialects.callOp(connectionId, op, req);
    const key = runningKey(connectionId, requestId);
    if (running.has(key)) throw invalidRedisRequest('requestId is already in use');
    const controller = new AbortController();
    running.set(key, controller);
    try {
      return await ctx.dialects.callOp(connectionId, op, req, { signal: controller.signal });
    } finally {
      running.delete(key);
    }
  }

  ctx.ipc.handle('redis:scan-keys', async req =>
    run(callTarget(req), 'redis.scanKeys', parseScanRequest(req))
  );
  ctx.ipc.handle('redis:key-info', async req =>
    run(callTarget(req), 'redis.keyInfo', parseKeyRequest(req))
  );
  ctx.ipc.handle('redis:key-types', async req =>
    run(callTarget(req), 'redis.keyTypes', parseKeyTypesRequest(req))
  );
  ctx.ipc.handle('redis:read-value', async req =>
    run(callTarget(req), 'redis.readValue', parseReadValueRequest(req))
  );
  ctx.ipc.handle('redis:command-docs', async req => run(callTarget(req), 'redis.commandDocs', {}));
  ctx.ipc.handle('redis:edit-value', async req =>
    run(callTarget(req), 'redis.editValue', parseEditValueRequest(req))
  );
  ctx.ipc.handle('redis:create-key', async req =>
    run(callTarget(req), 'redis.createKey', parseCreateKeyRequest(req))
  );
  ctx.ipc.handle('redis:set-key-ttl', async req =>
    run(callTarget(req), 'redis.setKeyTtl', parseSetTtlRequest(req))
  );
  ctx.ipc.handle('redis:rename-key', async req =>
    run(callTarget(req), 'redis.renameKey', parseRenameKeyRequest(req))
  );
  ctx.ipc.handle('redis:delete-key', async req =>
    run(callTarget(req), 'redis.deleteKey', parseKeyRequest(req))
  );
  ctx.ipc.handle('redis:cancel', async req => {
    const { connectionId, requestId } = cancelTarget(req);
    const controller = running.get(runningKey(connectionId, requestId));
    controller?.abort();
    return controller !== undefined;
  });

  async function openStream<K extends 'redis.pubsub' | 'redis.streamTail'>(
    target: Required<RedisCallTarget>,
    stream: K,
    req: DialectStreamRequest<K>,
    owner: Parameters<typeof ctx.dialects.openStream>[3]['owner'],
    portEvent: typeof REDIS_PUBSUB_PORT_EVENT | typeof REDIS_STREAM_PORT_EVENT
  ): Promise<DialectStreamOpenResult> {
    const key = runningKey(target.connectionId, target.requestId);
    if (running.has(key)) throw invalidRedisRequest('requestId is already in use');
    const controller = new AbortController();
    running.set(key, controller);
    try {
      return await ctx.dialects.openStream(target.connectionId, stream, req, {
        owner,
        portEvent,
        requestId: target.requestId,
        signal: controller.signal
      });
    } finally {
      running.delete(key);
    }
  }

  ctx.ipc.handle('redis:pubsub-open', async (req, event) =>
    openStream(
      cancelTarget(req),
      'redis.pubsub',
      parsePubSubOpenRequest(req),
      event.sender,
      REDIS_PUBSUB_PORT_EVENT
    )
  );
  ctx.ipc.handle('redis:pubsub-close', async req => {
    const { streamId } = parsePubSubCloseRequest(req);
    await ctx.dialects.closeStream(streamId);
  });
  ctx.ipc.handle('redis:pubsub-subscribe', async req =>
    run(callTarget(req), 'redis.pubsubSubscribe', parsePubSubSubRequest(req))
  );
  ctx.ipc.handle('redis:pubsub-unsubscribe', async req =>
    run(callTarget(req), 'redis.pubsubUnsubscribe', parsePubSubSubRequest(req))
  );
  ctx.ipc.handle('redis:pubsub-publish', async req =>
    run(callTarget(req), 'redis.pubsubPublish', parsePubSubPublishRequest(req))
  );
  ctx.ipc.handle('redis:pubsub-channels', async req =>
    run(callTarget(req), 'redis.pubsubChannels', parsePubSubChannelsRequest(req))
  );

  ctx.ipc.handle('redis:cluster-overview', async req =>
    run(callTarget(req), 'redis.clusterOverview', {})
  );
  ctx.ipc.handle('redis:module-features', async req =>
    run(callTarget(req), 'redis.moduleFeatures', {})
  );
  ctx.ipc.handle('redis:json-get', async req =>
    run(callTarget(req), 'redis.jsonGet', parseJsonPathRequest(req))
  );
  ctx.ipc.handle('redis:json-set', async req =>
    run(callTarget(req), 'redis.jsonSet', parseJsonSetRequest(req))
  );
  ctx.ipc.handle('redis:json-del', async req =>
    run(callTarget(req), 'redis.jsonDel', parseJsonDelRequest(req))
  );
  ctx.ipc.handle('redis:search-indexes', async req =>
    run(callTarget(req), 'redis.searchIndexes', parseSearchListRequest(req))
  );
  ctx.ipc.handle('redis:search-info', async req =>
    run(callTarget(req), 'redis.searchInfo', parseSearchIndexRequest(req))
  );
  ctx.ipc.handle('redis:search-query', async req =>
    run(callTarget(req), 'redis.searchQuery', parseSearchQueryRequest(req))
  );
  ctx.ipc.handle('redis:stream-info', async req =>
    run(callTarget(req), 'redis.streamInfo', parseKeyRequest(req))
  );
  ctx.ipc.handle('redis:stream-consumers', async req =>
    run(callTarget(req), 'redis.streamConsumers', parseStreamGroupRequest(req))
  );
  ctx.ipc.handle('redis:stream-pending', async req =>
    run(callTarget(req), 'redis.streamPending', parseStreamPendingRequest(req))
  );
  ctx.ipc.handle('redis:stream-action', async req =>
    run(callTarget(req), 'redis.streamAction', parseStreamActionRequest(req))
  );
  ctx.ipc.handle('redis:stream-tail-open', async (req, event) =>
    openStream(
      cancelTarget(req),
      'redis.streamTail',
      parseStreamTailOpenRequest(req),
      event.sender,
      REDIS_STREAM_PORT_EVENT
    )
  );
  ctx.ipc.handle('redis:stream-tail-close', async req => {
    const { streamId } = parseStreamTailCloseRequest(req);
    await ctx.dialects.closeStream(streamId);
  });
}
