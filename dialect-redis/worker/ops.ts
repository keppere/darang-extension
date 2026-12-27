// The pack's dialect ops and stream ops in the DB worker. Every op that
// writes (the key browser's writes, PUBLISH, the stream tools) declares `writes: true`, so the worker refuses it on a read-only connection.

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
  'redis.keyDetails': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.keyDetails(req, signal)
  },
  'redis.readValue': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.readValue(req, signal)
  },
  'redis.commandDocs': {
    writes: false,
    run: (adapter, _req, { signal }) => adapter.commandDocs(signal)
  },
  'redis.saveKey': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.saveKey(req, signal)
  },
  'redis.createKey': {
    writes: true,
    run: (adapter, req, { signal }) => adapter.createKey(req, signal)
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
  'redis.searchIndexes': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.searchIndexes(req, signal)
  },
  'redis.searchInfo': {
    writes: false,
    run: (adapter, req, { signal }) => adapter.searchIndexInfo(req, signal)
  },
  'redis.searchQuery': {
    // FT.SEARCH only reads.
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
