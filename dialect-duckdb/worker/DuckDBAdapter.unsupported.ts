// ──────────────────────────────────────────────
// DuckDBAdapter — the DatabaseAdapter methods this adapter does not serve yet, or never will.
//
//  - Triggers and events do not exist in DuckDB. Listing returns nothing; anything else says so.
// ──────────────────────────────────────────────

import type {
  TriggerInfo,
  TriggerDefinition,
  EventInfo,
  EventDefinition
} from '@shared/types/query.types';
import { duckdbError } from '@ext/dialect-duckdb/shared';

const noTriggers = () => duckdbError('DUCKDB_UNSUPPORTED', 'DuckDB does not support triggers.');
const noEvents = () => duckdbError('DUCKDB_UNSUPPORTED', 'DuckDB does not support events.');
export interface DuckDBAdapterUnsupportedMixin {
  getTriggers(database: string, schema?: string): Promise<TriggerInfo[]>;
  getTrigger(database: string, triggerName: string, schema?: string): Promise<TriggerDefinition>;
  createTrigger(database: string, definition: TriggerDefinition, schema?: string): Promise<void>;
  dropTrigger(database: string, triggerName: string, schema?: string): Promise<void>;
  updateTrigger(
    database: string,
    oldName: string,
    definition: TriggerDefinition,
    schema?: string
  ): Promise<void>;
  getEvents(database: string): Promise<EventInfo[]>;
  getEvent(database: string, eventName: string): Promise<EventDefinition>;
  createEvent(database: string, definition: EventDefinition): Promise<void>;
  dropEvent(database: string, eventName: string): Promise<void>;
}

export const duckdbAdapterUnsupportedMixin: DuckDBAdapterUnsupportedMixin = {
  async getTriggers() {
    return [];
  },
  async getTrigger() {
    throw noTriggers();
  },
  async createTrigger() {
    throw noTriggers();
  },
  async dropTrigger() {
    throw noTriggers();
  },
  async updateTrigger() {
    throw noTriggers();
  },
  async getEvents() {
    return [];
  },
  async getEvent() {
    throw noEvents();
  },
  async createEvent() {
    throw noEvents();
  },
  async dropEvent() {
    throw noEvents();
  }
};
