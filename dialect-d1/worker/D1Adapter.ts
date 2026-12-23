// ──────────────────────────────────────────────
// D1Adapter — implements DatabaseAdapter using Cloudflare's D1 REST API over HTTPS.
//
// Composed from D1Adapter.core.ts (connection lifecycle, HTTP transport, dialect helpers) plus
// one file per responsibility — schema, table, view, trigger, event, query, dml, transaction —
// assembled here via TypeScript interface merging + Object.assign, the same pattern
// SQLiteAdapter uses (D1 is SQLite under the hood, so most of the SQL text is shared/adapted
// from the sqlite/ adapter — only the execution transport differs: HTTP fetch instead of a
// native binding). Each mixin file's methods are typed `this: D1Adapter` (this file's merged
// type), so cross-file calls like `this.getTriggers(...)` inside editTable just work once
// everything is merged. See each file for its slice of the implementation.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { D1AdapterCore } from './D1Adapter.core';
import { d1AdapterSchemaMixin, type D1AdapterSchemaMixin } from './D1Adapter.schema';
import { d1AdapterTableMixin, type D1AdapterTableMixin } from './D1Adapter.table';
import { d1AdapterViewMixin, type D1AdapterViewMixin } from './D1Adapter.view';
import { d1AdapterTriggerMixin, type D1AdapterTriggerMixin } from './D1Adapter.trigger';
import { d1AdapterEventMixin, type D1AdapterEventMixin } from './D1Adapter.event';
import { d1AdapterQueryMixin, type D1AdapterQueryMixin } from './D1Adapter.query';
import { d1AdapterDmlMixin, type D1AdapterDmlMixin } from './D1Adapter.dml';
import { d1AdapterTransactionMixin, type D1AdapterTransactionMixin } from './D1Adapter.transaction';

// Deliberate mixin composition: the interface declares the shape Object.assign below actually
// adds to the prototype at module load, before any instance is constructed.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface D1Adapter
  extends
    D1AdapterSchemaMixin,
    D1AdapterTableMixin,
    D1AdapterViewMixin,
    D1AdapterTriggerMixin,
    D1AdapterEventMixin,
    D1AdapterQueryMixin,
    D1AdapterDmlMixin,
    D1AdapterTransactionMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class D1Adapter extends D1AdapterCore implements DatabaseAdapter {}

Object.assign(
  D1Adapter.prototype,
  d1AdapterSchemaMixin,
  d1AdapterTableMixin,
  d1AdapterViewMixin,
  d1AdapterTriggerMixin,
  d1AdapterEventMixin,
  d1AdapterQueryMixin,
  d1AdapterDmlMixin,
  d1AdapterTransactionMixin
);
