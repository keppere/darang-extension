// ──────────────────────────────────────────────
// MongoAdapter — DatabaseAdapter methods with no MongoDB meaning, or none yet. Lists are empty; the rest throw.
// ──────────────────────────────────────────────

import type {
  ColumnInfo,
  EventDefinition,
  EventInfo,
  ForeignKeyInfo,
  IndexInfo,
  QueryResult,
  TableDefinition,
  TriggerDefinition,
  TriggerInfo,
  ViewDefinition
} from '@shared/types/query.types';
import { mongoError } from '@ext/dialect-mongodb/shared';

const unsupported = (feature: string) =>
  mongoError('MONGO_UNSUPPORTED', `${feature} is not supported for MongoDB.`);

const notYet = (feature: string) =>
  mongoError('MONGO_NOT_AVAILABLE', `${feature} is not available yet for MongoDB.`);

export interface MongoAdapterUnsupportedMixin {
  query<T = Record<string, unknown>>(): Promise<QueryResult<T>>;
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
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

export const mongoAdapterUnsupportedMixin: MongoAdapterUnsupportedMixin = {
  async query() {
    throw notYet('Running queries');
  },
  async getCollations() {
    return [];
  },
  async createDatabase() {
    throw notYet('Creating a database');
  },
  async dropDatabase() {
    throw notYet('Dropping a database');
  },
  async editDatabase() {
    throw unsupported('Renaming databases');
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
    throw unsupported('Creating a collection from a table definition');
  },
  async dropTable() {
    throw notYet('Dropping a collection');
  },
  async editTable() {
    throw unsupported('Editing a collection as a table');
  },
  async getView() {
    throw notYet('Editing views');
  },
  async createOrReplaceView() {
    throw notYet('Editing views');
  },
  async dropView() {
    throw notYet('Editing views');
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
    throw unsupported('Editing rows in the result grid');
  },
  async deleteRow() {
    throw unsupported('Editing rows in the result grid');
  },
  async insertRow() {
    throw unsupported('Editing rows in the result grid');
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
