// ──────────────────────────────────────────────
// MSSQLAdapter — implements DatabaseAdapter for Microsoft SQL Server.
//
// In Phase 2a, Core provides connection lifecycle, metadata pools, pinned sessions,
// multi-result query engine, and basic transaction/database operations.
// In Phase 2b, Schema mixin provides catalog introspection for databases, schemas,
// tables, columns, indexes, foreign keys, check constraints, primary keys, and sequences.
// In Phase 3 - Phase 4, DML, Table, View, Trigger, and Routine mixins provide full object editing.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { MSSQLAdapterCore } from './MSSQLAdapter.core';
import { mssqlAdapterSchemaMixin, type MSSQLAdapterSchemaMixin } from './MSSQLAdapter.schema';
import { mssqlAdapterDmlMixin, type MSSQLAdapterDmlMixin } from './MSSQLAdapter.dml';
import { mssqlAdapterTableMixin, type MSSQLAdapterTableMixin } from './MSSQLAdapter.table';
import { mssqlAdapterViewMixin, type MSSQLAdapterViewMixin } from './MSSQLAdapter.view';
import { mssqlAdapterTriggerMixin, type MSSQLAdapterTriggerMixin } from './MSSQLAdapter.trigger';
import { mssqlAdapterRoutineMixin, type MSSQLAdapterRoutineMixin } from './MSSQLAdapter.routine';
import type { EventInfo, EventDefinition } from '@shared/types/query.types';

// Deliberate mixin composition: the interface declares the shape Object.assign below actually
// adds to the prototype at module load, before any instance is constructed. Every mixin's methods
// are reached purely through Object.assign — do not add explicit delegating methods to the class
// body for a mixin's own methods (redundant: Object.assign runs after class definition and
// overwrites them anyway with the same function, just without the extra indirection).
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface MSSQLAdapter
  extends
    MSSQLAdapterSchemaMixin,
    MSSQLAdapterDmlMixin,
    MSSQLAdapterTableMixin,
    MSSQLAdapterViewMixin,
    MSSQLAdapterTriggerMixin,
    MSSQLAdapterRoutineMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MSSQLAdapter extends MSSQLAdapterCore implements DatabaseAdapter {
  // ── Events: SQL Server has none, but they're non-optional on DatabaseAdapter ──

  async getEvents(_database: string): Promise<EventInfo[]> {
    return [];
  }

  async getEvent(_database: string, _eventName: string): Promise<EventDefinition> {
    throw new Error('Events are not supported in MSSQL.');
  }

  async createEvent(_database: string, _definition: EventDefinition): Promise<void> {
    throw new Error('Events are not supported in MSSQL.');
  }

  async dropEvent(_database: string, _eventName: string): Promise<void> {
    throw new Error('Events are not supported in MSSQL.');
  }
}

Object.assign(
  MSSQLAdapter.prototype,
  mssqlAdapterSchemaMixin,
  mssqlAdapterDmlMixin,
  mssqlAdapterTableMixin,
  mssqlAdapterViewMixin,
  mssqlAdapterTriggerMixin,
  mssqlAdapterRoutineMixin
);
