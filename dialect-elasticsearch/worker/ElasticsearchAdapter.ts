// ──────────────────────────────────────────────
// ElasticsearchAdapter — implements DatabaseAdapter using @elastic/elasticsearch.
//
// Composed from ElasticsearchAdapter.core.ts (connection lifecycle, error enrichment,
// dialect helpers) plus ElasticsearchAdapter.schema.ts and ElasticsearchAdapter.query.ts,
// assembled here via TypeScript interface merging + Object.assign, matching PostgreSQLAdapter.ts.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { ElasticsearchAdapterCore } from './ElasticsearchAdapter.core';
import {
  elasticsearchAdapterSchemaMixin,
  type ElasticsearchAdapterSchemaMixin
} from './ElasticsearchAdapter.schema';
import {
  elasticsearchAdapterQueryMixin,
  type ElasticsearchAdapterQueryMixin
} from './ElasticsearchAdapter.query';
import {
  elasticsearchAdapterTableMixin,
  type ElasticsearchAdapterTableMixin
} from './ElasticsearchAdapter.table';
import {
  elasticsearchAdapterViewMixin,
  type ElasticsearchAdapterViewMixin
} from './ElasticsearchAdapter.view';
import {
  elasticsearchAdapterTriggerMixin,
  type ElasticsearchAdapterTriggerMixin
} from './ElasticsearchAdapter.trigger';
import {
  elasticsearchAdapterEventMixin,
  type ElasticsearchAdapterEventMixin
} from './ElasticsearchAdapter.event';
import {
  elasticsearchAdapterDmlMixin,
  type ElasticsearchAdapterDmlMixin
} from './ElasticsearchAdapter.dml';

// Deliberate mixin composition: the interface declares the shape Object.assign below actually
// adds to the prototype at module load, before any instance is constructed.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface ElasticsearchAdapter
  extends
    ElasticsearchAdapterCore,
    ElasticsearchAdapterSchemaMixin,
    ElasticsearchAdapterQueryMixin,
    ElasticsearchAdapterTableMixin,
    ElasticsearchAdapterViewMixin,
    ElasticsearchAdapterTriggerMixin,
    ElasticsearchAdapterEventMixin,
    ElasticsearchAdapterDmlMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ElasticsearchAdapter extends ElasticsearchAdapterCore implements DatabaseAdapter {}

Object.assign(
  ElasticsearchAdapter.prototype,
  elasticsearchAdapterSchemaMixin,
  elasticsearchAdapterQueryMixin,
  elasticsearchAdapterTableMixin,
  elasticsearchAdapterViewMixin,
  elasticsearchAdapterTriggerMixin,
  elasticsearchAdapterEventMixin,
  elasticsearchAdapterDmlMixin
);
