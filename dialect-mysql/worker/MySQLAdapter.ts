// ──────────────────────────────────────────────
// MySQLAdapter — implements DatabaseAdapter using mysql2.
//
// Composed from MySQLAdapter.core.ts (connection lifecycle, transactions, query engine, dialect
// helpers) plus one file per responsibility — schema, table, view, trigger, event, dml —
// assembled here via TypeScript interface merging + Object.assign. Each mixin file's methods are
// typed `this: MySQLAdapter` (this file's merged type), so cross-file calls like
// `this.getColumns(...)` inside editTable just work once everything is merged. See each file for
// its slice of the implementation.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { MySQLAdapterCore } from './MySQLAdapter.core';
import { mysqlAdapterSchemaMixin, type MySQLAdapterSchemaMixin } from './MySQLAdapter.schema';
import { mysqlAdapterTableMixin, type MySQLAdapterTableMixin } from './MySQLAdapter.table';
import { mysqlAdapterViewMixin, type MySQLAdapterViewMixin } from './MySQLAdapter.view';
import { mysqlAdapterTriggerMixin, type MySQLAdapterTriggerMixin } from './MySQLAdapter.trigger';
import { mysqlAdapterEventMixin, type MySQLAdapterEventMixin } from './MySQLAdapter.event';
import { mysqlAdapterRoutineMixin, type MySQLAdapterRoutineMixin } from './MySQLAdapter.routine';
import { mysqlAdapterDmlMixin, type MySQLAdapterDmlMixin } from './MySQLAdapter.dml';

// Re-exported so existing external imports of `isCompoundDDL` from './MySQLAdapter' keep working
// (its implementation lives in MySQLAdapter.core.ts, alongside the query engine that uses it).
export { isCompoundDDL } from './MySQLAdapter.core';

// Deliberate mixin composition: the interface declares the shape Object.assign below actually
// adds to the prototype at module load, before any instance is constructed.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface MySQLAdapter
  extends
    MySQLAdapterSchemaMixin,
    MySQLAdapterTableMixin,
    MySQLAdapterViewMixin,
    MySQLAdapterTriggerMixin,
    MySQLAdapterEventMixin,
    MySQLAdapterRoutineMixin,
    MySQLAdapterDmlMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MySQLAdapter extends MySQLAdapterCore implements DatabaseAdapter {}

Object.assign(
  MySQLAdapter.prototype,
  mysqlAdapterSchemaMixin,
  mysqlAdapterTableMixin,
  mysqlAdapterViewMixin,
  mysqlAdapterTriggerMixin,
  mysqlAdapterEventMixin,
  mysqlAdapterRoutineMixin,
  mysqlAdapterDmlMixin
);
