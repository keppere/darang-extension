// ──────────────────────────────────────────────
// SQLiteAdapter — implements DatabaseAdapter using better-sqlite3.
//
// Composed from SQLiteAdapter.core.ts (connection lifecycle, transactions, dialect helpers) plus
// one file per responsibility — schema, table, view, trigger, event, query, dml — assembled here
// via TypeScript interface merging + Object.assign. Each mixin file's methods are typed
// `this: SQLiteAdapter` (this file's merged type), so cross-file calls like `this.getColumns(...)`
// inside editTable just work once everything is merged. See each file for its slice of the
// implementation.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { SQLiteAdapterCore } from './SQLiteAdapter.core';
import { sqliteAdapterSchemaMixin, type SQLiteAdapterSchemaMixin } from './SQLiteAdapter.schema';
import { sqliteAdapterTableMixin, type SQLiteAdapterTableMixin } from './SQLiteAdapter.table';
import { sqliteAdapterViewMixin, type SQLiteAdapterViewMixin } from './SQLiteAdapter.view';
import { sqliteAdapterTriggerMixin, type SQLiteAdapterTriggerMixin } from './SQLiteAdapter.trigger';
import { sqliteAdapterEventMixin, type SQLiteAdapterEventMixin } from './SQLiteAdapter.event';
import { sqliteAdapterQueryMixin, type SQLiteAdapterQueryMixin } from './SQLiteAdapter.query';
import { sqliteAdapterDmlMixin, type SQLiteAdapterDmlMixin } from './SQLiteAdapter.dml';
import {
  sqliteAdapterMaintenanceMixin,
  type SQLiteAdapterMaintenanceMixin
} from './SQLiteAdapter.maintenance';

// Deliberate mixin composition: the interface declares the shape Object.assign below actually
// adds to the prototype at module load, before any instance is constructed.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface SQLiteAdapter
  extends
    SQLiteAdapterSchemaMixin,
    SQLiteAdapterTableMixin,
    SQLiteAdapterViewMixin,
    SQLiteAdapterTriggerMixin,
    SQLiteAdapterEventMixin,
    SQLiteAdapterQueryMixin,
    SQLiteAdapterDmlMixin,
    SQLiteAdapterMaintenanceMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SQLiteAdapter extends SQLiteAdapterCore implements DatabaseAdapter {}

Object.assign(
  SQLiteAdapter.prototype,
  sqliteAdapterSchemaMixin,
  sqliteAdapterTableMixin,
  sqliteAdapterViewMixin,
  sqliteAdapterTriggerMixin,
  sqliteAdapterEventMixin,
  sqliteAdapterQueryMixin,
  sqliteAdapterDmlMixin,
  sqliteAdapterMaintenanceMixin
);
