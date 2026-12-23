// ──────────────────────────────────────────────
// RedisAdapter — SQL/relational DatabaseAdapter methods that do not apply to Redis.
//
// Listing relational objects (tables, columns, indexes, FKs, triggers, events) returns empty
// lists; relational DDL/DML and SQL transactions throw REDIS_UNSUPPORTED. The Redis command
// console arrives in R5.
// ──────────────────────────────────────────────

import type {
  ColumnInfo,
  EventDefinition,
  EventInfo,
  ForeignKeyInfo,
  IndexInfo,
  TableDefinition,
  TableInfo,
  TriggerDefinition,
  TriggerInfo,
  ViewDefinition
} from '@shared/types/query.types';
import { redisError } from '@ext/dialect-redis/shared';

const unsupported = (feature: string) =>
  redisError('REDIS_UNSUPPORTED', `${feature} is not supported for Redis.`);

export interface RedisAdapterUnsupportedMixin {
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
  getTables(database: string, schema?: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>;
  getIndexes(database: string, table: string, schema?: string): Promise<IndexInfo[]>;
  getForeignKeys(database: string, table: string, schema?: string): Promise<ForeignKeyInfo[]>;
  getPrimaryKeys(database: string, table: string, schema?: string): Promise<string[]>;
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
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
  updateRow(): Promise<{ affectedRows: number }>;
  deleteRow(): Promise<{ affectedRows: number }>;
  insertRow(): Promise<{ affectedRows: number; insertId?: number | string }>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export const redisAdapterUnsupportedMixin: RedisAdapterUnsupportedMixin = {
  async getCollations() {
    return [];
  },
  async createDatabase() {
    throw unsupported('Creating databases');
  },
  async dropDatabase() {
    throw unsupported('Dropping databases');
  },
  async editDatabase() {
    throw unsupported('Renaming databases');
  },
  async getTables() {
    return [];
  },
  async getColumns() {
    return [];
  },
  async getIndexes() {
    return [];
  },
  async getForeignKeys() {
    return [];
  },
  async getPrimaryKeys() {
    return [];
  },
  async createTable() {
    throw unsupported('Creating tables');
  },
  async dropTable() {
    throw unsupported('Dropping tables');
  },
  async editTable() {
    throw unsupported('Editing tables');
  },
  async getView() {
    throw unsupported('Views');
  },
  async createOrReplaceView() {
    throw unsupported('Views');
  },
  async dropView() {
    throw unsupported('Views');
  },
  async getTriggers() {
    return [];
  },
  async getTrigger() {
    throw unsupported('Triggers');
  },
  async createTrigger() {
    throw unsupported('Triggers');
  },
  async dropTrigger() {
    throw unsupported('Triggers');
  },
  async updateTrigger() {
    throw unsupported('Triggers');
  },
  async getEvents() {
    return [];
  },
  async getEvent() {
    throw unsupported('Events');
  },
  async createEvent() {
    throw unsupported('Events');
  },
  async dropEvent() {
    throw unsupported('Events');
  },
  async updateRow() {
    throw unsupported('Relational grid row editing');
  },
  async deleteRow() {
    throw unsupported('Relational grid row editing');
  },
  async insertRow() {
    throw unsupported('Relational grid row editing');
  },
  async beginTransaction() {
    throw unsupported('SQL transactions');
  },
  async commit() {
    throw unsupported('SQL transactions');
  },
  async rollback() {
    throw unsupported('SQL transactions');
  }
};
