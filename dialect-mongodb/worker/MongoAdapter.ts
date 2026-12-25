import type { DatabaseAdapter } from '@host/worker/dialect';
import { MongoAdapterCore } from './MongoAdapter.core';
import { mongoAdapterQueryMixin, type MongoAdapterQueryMixin } from './MongoAdapter.query';
import { mongoAdapterSchemaMixin, type MongoAdapterSchemaMixin } from './MongoAdapter.schema';
import {
  mongoAdapterUnsupportedMixin,
  type MongoAdapterUnsupportedMixin
} from './MongoAdapter.unsupported';

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- the interface declares what Object.assign below adds to the prototype at module load
export interface MongoAdapter
  extends
    MongoAdapterCore,
    MongoAdapterQueryMixin,
    MongoAdapterSchemaMixin,
    MongoAdapterUnsupportedMixin {}

/** `DatabaseAdapter` over the official MongoDB driver, split by concern into the `MongoAdapter.*.ts` mixins. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- see the interface above
export class MongoAdapter extends MongoAdapterCore implements DatabaseAdapter {}

Object.assign(
  MongoAdapter.prototype,
  mongoAdapterQueryMixin,
  mongoAdapterSchemaMixin,
  mongoAdapterUnsupportedMixin
);
