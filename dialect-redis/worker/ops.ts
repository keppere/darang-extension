// The pack's dialect ops and stream ops in the DB worker. Every op that
// writes (R4's key-browser writes, PUBLISH, R8's stream tools, R11's JSON edits) declares `writes: true`, so the worker refuses it on a read-only connection.

import type { DialectWorkerOps, DialectWorkerStreams } from '@host/worker/dialect';
import type { RedisAdapter } from './RedisAdapter';

export const redisWorkerOps: DialectWorkerOps<RedisAdapter> = {
  'redis.scanKeys': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.scanKeys(req, signal)
  },
  'redis.keyInfo': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.keyInfo(req, signal)
  },
  'redis.keyTypes': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.keyTypes(req, signal)
  },
  'redis.readValue': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.readValue(req, signal)
  },
  'redis.commandDocs': {
    writes: false,
    run: (adapter, _req, { signal }) => adapter.commandDocs(signal)
  },
  'redis.editValue': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.editValue(req, signal)
  },
  'redis.createKey': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.createKey(req, signal)
  },
  'redis.setKeyTtl': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.setKeyTtl(req, signal)
  },
  'redis.renameKey': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.renameKey(req, signal)
  },
  'redis.deleteKey': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.deleteKey(req, signal)
  },
  'redis.pubsubSubscribe': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.pubsubSubscribe(req, signal)
  },
  'redis.pubsubUnsubscribe': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.pubsubUnsubscribe(req, signal)
  },
  'redis.pubsubPublish': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.pubsubPublish(req, signal)
  },
  'redis.pubsubChannels': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.pubsubChannels(req, signal)
  },
  'redis.streamInfo': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.streamInfo(req, signal)
  },
  'redis.streamConsumers': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.streamConsumers(req, signal)
  },
  'redis.streamPending': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.streamPending(req, signal)
  },
  'redis.clusterOverview': {
    writes: false,
    run: (adapter, _req, { signal }) => adapter.clusterOverview(signal)
  },
  'redis.moduleFeatures': {
    writes: false,
    run: (adapter, _req, { signal }) => adapter.moduleFeatures(signal)
  },
  'redis.jsonGet': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.jsonGet(req, signal)
  },
  'redis.jsonSet': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.jsonSet(req, signal)
  },
  'redis.jsonDel': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.jsonDel(req, signal)
  },
  'redis.searchIndexes': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.searchIndexes(req, signal)
  },
  'redis.searchInfo': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.searchIndexInfo(req, signal)
  },
  'redis.searchQuery': {
    // FT.SEARCH and FT.AGGREGATE only read; the worker checks the query's options cannot write.
    writes: false,
    run: (adapter, req, { signal }) => adapter.searchQuery(req, signal)
  },
  'redis.streamAction': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.streamAction(req, signal)
  }
};

export const redisWorkerStreams: DialectWorkerStreams<RedisAdapter> = {
  'redis.pubsub': {
    open: (adapter, req, sink, ctx) => adapter.openPubSubStream(req, sink, ctx)
  },
  'redis.streamTail': {
    open: (adapter, req, sink, ctx) => adapter.openStreamTail(req, sink, ctx)
  }
};
