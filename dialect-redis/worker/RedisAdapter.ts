// ──────────────────────────────────────────────
// RedisAdapter — implements DatabaseAdapter using node-redis v5.
//
// RedisAdapter.core.ts holds the connection lifecycle (D3a client model); the key browser's reads
// come from RedisAdapter.keys.ts and .values.ts, and the relational methods that do not apply to
// Redis from RedisAdapter.unsupported.ts, assembled with interface merging + Object.assign as in
// ElasticsearchAdapter.ts.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { RedisAdapterCore } from './RedisAdapter.core';
import { redisAdapterClusterMixin, type RedisAdapterClusterMixin } from './RedisAdapter.cluster';
import { redisAdapterDetailsMixin, type RedisAdapterDetailsMixin } from './RedisAdapter.details';
import { redisAdapterEditsMixin, type RedisAdapterEditsMixin } from './RedisAdapter.edits';
import { redisAdapterKeysMixin, type RedisAdapterKeysMixin } from './RedisAdapter.keys';
import { redisAdapterModulesMixin, type RedisAdapterModulesMixin } from './RedisAdapter.modules';
import { redisAdapterPubSubMixin, type RedisAdapterPubSubMixin } from './RedisAdapter.pubsub';
import { redisAdapterStreamsMixin, type RedisAdapterStreamsMixin } from './RedisAdapter.streams';
import { redisAdapterQueryMixin, type RedisAdapterQueryMixin } from './RedisAdapter.query';
import { redisAdapterValuesMixin, type RedisAdapterValuesMixin } from './RedisAdapter.values';
import {
  redisAdapterUnsupportedMixin,
  type RedisAdapterUnsupportedMixin
} from './RedisAdapter.unsupported';

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- the interface declares what Object.assign below adds to the prototype at module load
export interface RedisAdapter
  extends
    RedisAdapterCore,
    RedisAdapterKeysMixin,
    RedisAdapterDetailsMixin,
    RedisAdapterPubSubMixin,
    RedisAdapterQueryMixin,
    RedisAdapterValuesMixin,
    RedisAdapterEditsMixin,
    RedisAdapterStreamsMixin,
    RedisAdapterClusterMixin,
    RedisAdapterModulesMixin,
    RedisAdapterUnsupportedMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- see the interface above
export class RedisAdapter extends RedisAdapterCore implements DatabaseAdapter {}

Object.assign(
  RedisAdapter.prototype,
  redisAdapterKeysMixin,
  redisAdapterDetailsMixin,
  redisAdapterPubSubMixin,
  redisAdapterQueryMixin,
  redisAdapterValuesMixin,
  redisAdapterEditsMixin,
  redisAdapterStreamsMixin,
  redisAdapterClusterMixin,
  redisAdapterModulesMixin,
  redisAdapterUnsupportedMixin
);
