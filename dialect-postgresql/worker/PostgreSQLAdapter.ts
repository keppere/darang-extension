// ──────────────────────────────────────────────
// PostgreSQLAdapter — implements DatabaseAdapter using node-postgres (pg).
//
// Composed from PostgreSQLAdapter.core.ts (connection lifecycle, transactions, query engine,
// dialect helpers) plus one file per responsibility — schema, table, view, trigger, event,
// function, dml — assembled here via TypeScript interface merging + Object.assign. Each mixin
// file's methods are typed `this: PostgreSQLAdapter` (this file's merged type), so cross-file
// calls like `this.getColumns(...)` inside editTable just work once everything is merged. See
// each file for its slice of the implementation.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { PostgreSQLAdapterCore } from './PostgreSQLAdapter.core';
import {
  postgresqlAdapterSchemaMixin,
  type PostgreSQLAdapterSchemaMixin
} from './PostgreSQLAdapter.schema';
import {
  postgresqlAdapterTableMixin,
  type PostgreSQLAdapterTableMixin
} from './PostgreSQLAdapter.table';
import {
  postgresqlAdapterViewMixin,
  type PostgreSQLAdapterViewMixin
} from './PostgreSQLAdapter.view';
import {
  postgresqlAdapterTriggerMixin,
  type PostgreSQLAdapterTriggerMixin
} from './PostgreSQLAdapter.trigger';
import {
  postgresqlAdapterEventMixin,
  type PostgreSQLAdapterEventMixin
} from './PostgreSQLAdapter.event';
import {
  postgresqlAdapterFunctionMixin,
  type PostgreSQLAdapterFunctionMixin
} from './PostgreSQLAdapter.function';
import { postgresqlAdapterDmlMixin, type PostgreSQLAdapterDmlMixin } from './PostgreSQLAdapter.dml';
import {
  postgresqlAdapterTypeMixin,
  type PostgreSQLAdapterTypeMixin
} from './PostgreSQLAdapter.type';
import {
  postgresqlAdapterRoleMixin,
  type PostgreSQLAdapterRoleMixin
} from './PostgreSQLAdapter.role';
import { postgresqlAdapterRlsMixin, type PostgreSQLAdapterRlsMixin } from './PostgreSQLAdapter.rls';
import {
  postgresqlAdapterExtensionMixin,
  type PostgreSQLAdapterExtensionMixin
} from './PostgreSQLAdapter.extension';
import {
  postgresqlAdapterSessionMixin,
  type PostgreSQLAdapterSessionMixin
} from './PostgreSQLAdapter.session';

// Deliberate mixin composition: the interface declares the shape Object.assign below actually
// adds to the prototype at module load, before any instance is constructed.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface PostgreSQLAdapter
  extends
    PostgreSQLAdapterSchemaMixin,
    PostgreSQLAdapterTableMixin,
    PostgreSQLAdapterViewMixin,
    PostgreSQLAdapterTriggerMixin,
    PostgreSQLAdapterEventMixin,
    PostgreSQLAdapterFunctionMixin,
    PostgreSQLAdapterDmlMixin,
    PostgreSQLAdapterTypeMixin,
    PostgreSQLAdapterRoleMixin,
    PostgreSQLAdapterRlsMixin,
    PostgreSQLAdapterExtensionMixin,
    PostgreSQLAdapterSessionMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class PostgreSQLAdapter extends PostgreSQLAdapterCore implements DatabaseAdapter {}

Object.assign(
  PostgreSQLAdapter.prototype,
  postgresqlAdapterSchemaMixin,
  postgresqlAdapterTableMixin,
  postgresqlAdapterViewMixin,
  postgresqlAdapterTriggerMixin,
  postgresqlAdapterEventMixin,
  postgresqlAdapterFunctionMixin,
  postgresqlAdapterDmlMixin,
  postgresqlAdapterTypeMixin,
  postgresqlAdapterRoleMixin,
  postgresqlAdapterRlsMixin,
  postgresqlAdapterExtensionMixin,
  postgresqlAdapterSessionMixin
);
