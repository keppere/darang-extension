import type { DialectStreamOpenResult, DialectStreamPortHandoff } from '@host/shared/dialects';
import type {
  RedisKeyInfo,
  RedisKeyRequest,
  RedisKeyTypesRequest,
  RedisReadValueRequest,
  RedisScanPage,
  RedisScanRequest,
  RedisValuePage
} from './redisKeys';
import type { RedisCommandDoc } from './redisCommandCatalog';
import type {
  RedisCreateKeyRequest,
  RedisEditResult,
  RedisEditValueRequest,
  RedisRenameKeyRequest,
  RedisSetTtlRequest
} from './redisEdits';
import type {
  RedisPubSubChannelsRequest,
  RedisPubSubChannelsResult,
  RedisPubSubCloseRequest,
  RedisPubSubOpenRequest,
  RedisPubSubOpenResult,
  RedisPubSubPublishRequest,
  RedisPubSubPublishResult,
  RedisPubSubSubRequest,
  RedisPubSubSubscriptions
} from './redisPubsub';
import type {
  RedisStreamActionRequest,
  RedisStreamActionResult,
  RedisStreamConsumerInfo,
  RedisStreamGroupRequest,
  RedisStreamOverview,
  RedisStreamPendingPage,
  RedisStreamPendingRequest,
  RedisStreamTailCloseRequest,
  RedisStreamTailOpenRequest
} from './redisStreams';
import type { RedisClusterOverview } from './redisCluster';
import type {
  RedisJsonDelRequest,
  RedisJsonPathRequest,
  RedisJsonSetRequest,
  RedisJsonValue,
  RedisModuleFeatures,
  RedisSearchIndexInfo,
  RedisSearchIndexRequest,
  RedisSearchQueryRequest,
  RedisSearchQueryResult
} from './redisModules';

/** Which open connection a call is for, and an id the window may later cancel it by (`redis:cancel`). */
export interface RedisCallTarget {
  connectionId: string;
  requestId?: string;
}

export interface RedisCancelRequest {
  connectionId: string;
  requestId: string;
}

// The Redis pack's IPC, merged into the core contract under the manifest's `redis:`
// prefix. Each handler validates its request in main and runs the matching `redis.*` dialect op in the connection's worker.
declare module '@shared/types/ipc.types' {
  interface IpcChannels {
    /** One page of a pull-based SCAN: keys until the page target or the time budget, then the cursor to go on from. */
    'redis:scan-keys': { req: RedisCallTarget & RedisScanRequest; res: RedisScanPage };
    /** TYPE, PTTL, MEMORY USAGE, OBJECT ENCODING and length of one key. */
    'redis:key-info': { req: RedisCallTarget & RedisKeyRequest; res: RedisKeyInfo };
    /** TYPE of each key, in the same order. */
    'redis:key-types': { req: RedisCallTarget & RedisKeyTypesRequest; res: string[] };
    /** One page of a key's value, read binary-safe. */
    'redis:read-value': { req: RedisCallTarget & RedisReadValueRequest; res: RedisValuePage };
    /** Cached `COMMAND DOCS` for completion and hover in the command console (empty when refused). */
    'redis:command-docs': { req: RedisCallTarget; res: RedisCommandDoc[] };
    /** One value edit, compared under WATCH against what the editor loaded (REDIS_CONFLICT when it changed). */
    'redis:edit-value': { req: RedisCallTarget & RedisEditValueRequest; res: RedisEditResult };
    /** A new key with its first value and optional TTL (REDIS_EXISTS when the name is taken). */
    'redis:create-key': { req: RedisCallTarget & RedisCreateKeyRequest; res: RedisEditResult };
    /** PEXPIRE, or PERSIST when ttlMs is null. */
    'redis:set-key-ttl': { req: RedisCallTarget & RedisSetTtlRequest; res: RedisEditResult };
    /** RENAMENX, or RENAME with overwrite. */
    'redis:rename-key': { req: RedisCallTarget & RedisRenameKeyRequest; res: RedisEditResult };
    /** UNLINK (the window confirms first). */
    'redis:delete-key': { req: RedisCallTarget & RedisKeyRequest; res: RedisEditResult };
    /** Cancels the call started with this `requestId` on that connection; false when it already finished. */
    'redis:cancel': { req: RedisCancelRequest; res: boolean };
    /** Opens a dedicated Pub/Sub subscriber stream and posts its MessagePort on `redis:pubsub-port`. */
    'redis:pubsub-open': {
      req: Required<RedisCallTarget> & RedisPubSubOpenRequest;
      res: RedisPubSubOpenResult;
    };
    /** Closes an active Pub/Sub stream and destroys its subscriber client. */
    'redis:pubsub-close': { req: RedisPubSubCloseRequest; res: void };
    /** Subscribes channels and/or patterns on an open Pub/Sub stream. */
    'redis:pubsub-subscribe': {
      req: RedisCallTarget & RedisPubSubSubRequest;
      res: RedisPubSubSubscriptions;
    };
    /** Unsubscribes explicit channels and/or patterns on an open Pub/Sub stream. */
    'redis:pubsub-unsubscribe': {
      req: RedisCallTarget & RedisPubSubSubRequest;
      res: RedisPubSubSubscriptions;
    };
    /** Publishes a message on a channel via the database's metadata client (guarded write). */
    'redis:pubsub-publish': {
      req: RedisCallTarget & RedisPubSubPublishRequest;
      res: RedisPubSubPublishResult;
    };
    /** Lists active Pub/Sub channels and their subscriber counts (`PUBSUB CHANNELS` + `NUMSUB`). */
    'redis:pubsub-channels': {
      req: RedisCallTarget & RedisPubSubChannelsRequest;
      res: RedisPubSubChannelsResult;
    };
    /** XINFO STREAM and XINFO GROUPS of one stream key. */
    'redis:stream-info': { req: RedisCallTarget & RedisKeyRequest; res: RedisStreamOverview };
    /** XINFO CONSUMERS of one group. */
    'redis:stream-consumers': {
      req: RedisCallTarget & RedisStreamGroupRequest;
      res: RedisStreamConsumerInfo[];
    };
    /** A group's pending summary and one XPENDING page. */
    'redis:stream-pending': {
      req: RedisCallTarget & RedisStreamPendingRequest;
      res: RedisStreamPendingPage;
    };
    /** XACK, XCLAIM, XAUTOCLAIM, XGROUP CREATE/DESTROY/SETID/DELCONSUMER or XTRIM (a declared write). */
    'redis:stream-action': {
      req: RedisCallTarget & RedisStreamActionRequest;
      res: RedisStreamActionResult;
    };
    /** Opens a live tail (XREAD BLOCK on its own client) and posts its MessagePort on `redis:stream-port`. */
    'redis:stream-tail-open': {
      req: Required<RedisCallTarget> & RedisStreamTailOpenRequest;
      res: DialectStreamOpenResult;
    };
    /** Cluster mode: `CLUSTER INFO`, `CLUSTER NODES` and each master's INFO figures. */
    'redis:cluster-overview': { req: RedisCallTarget; res: RedisClusterOverview };
    /** Closes a live tail and destroys its client. */
    'redis:stream-tail-close': { req: RedisStreamTailCloseRequest; res: void };
    /** Which RedisJSON and Search commands the server has, from `COMMAND INFO` (none when it is refused). */
    'redis:module-features': { req: RedisCallTarget; res: RedisModuleFeatures };
    /** `JSON.GET key path`; null when nothing is there. */
    'redis:json-get': { req: RedisCallTarget & RedisJsonPathRequest; res: RedisJsonValue | null };
    /** `JSON.SET key path value`, compared under WATCH with what the editor loaded (a declared write). */
    'redis:json-set': { req: RedisCallTarget & RedisJsonSetRequest; res: RedisEditResult };
    /** `JSON.DEL key path`, compared the same way (a declared write). */
    'redis:json-del': { req: RedisCallTarget & RedisJsonDelRequest; res: RedisEditResult };
    /** `FT._LIST`: the Search indexes (database 0 only). */
    'redis:search-indexes': { req: RedisCallTarget & { database: number }; res: string[] };
    /** `FT.INFO` of one index. */
    'redis:search-info': {
      req: RedisCallTarget & RedisSearchIndexRequest;
      res: RedisSearchIndexInfo;
    };
    /** `FT.SEARCH` or `FT.AGGREGATE` on one index, as rows. */
    'redis:search-query': {
      req: RedisCallTarget & RedisSearchQueryRequest;
      res: RedisSearchQueryResult;
    };
  }
}

declare module '@shared/types/ipc.events' {
  interface IpcEvents {
    'redis:pubsub-port': DialectStreamPortHandoff;
    'redis:stream-port': DialectStreamPortHandoff;
  }
}
