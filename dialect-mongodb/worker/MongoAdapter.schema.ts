// ──────────────────────────────────────────────
// MongoAdapter — databases, collections and views, and what the host asks of a table: its columns and indexes.
// ──────────────────────────────────────────────

import type { ColumnInfo, IndexInfo, TableInfo } from '@shared/types/query.types';
import { mongoError } from '@ext/dialect-mongodb/shared';
import { mongoSystemDatabases } from '@ext/dialect-mongodb/shared/caps/connection';
import { schemaColumns } from '@ext/dialect-mongodb/shared/schemaFields';
import type { MongoAdapter } from './MongoAdapter';
import { listDatabases } from './MongoAdapter.core';
import { listIndexes } from './ops.indexes';
import { analyseSchema } from './schemaAnalysis';

/** What the host's own refusal of a writing op carries (`DIALECT_OP_READ_ONLY_CODE`, which a worker cannot import). */
const READ_ONLY_CODE = 'EREADONLY';

export interface MongoAdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getTables(database: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string): Promise<ColumnInfo[]>;
  getIndexes(database: string, table: string): Promise<IndexInfo[]>;
  dropDatabase(name: string): Promise<void>;
}

const byName = (a: string, b: string) => a.localeCompare(b);

/** The last column list each adapter was asked for: the next one waits, so a caller with many does not load the server. */
const lastColumns = new WeakMap<object, Promise<unknown>>();

export const mongoAdapterSchemaMixin: MongoAdapterSchemaMixin & ThisType<MongoAdapter> = {
  async getDatabases() {
    const { databases } = await this.run(listDatabases);
    return databases.map(({ name }) => name).sort(byName);
  },

  async getTables(database) {
    // `nameOnly` with `authorizedCollections` needs no `listCollections` privilege and takes no lock on each collection.
    const collections = await this.run(client =>
      client
        .db(database)
        .listCollections({}, { nameOnly: true, authorizedCollections: true })
        .toArray()
    );
    return collections
      .filter(({ name }) => !name.startsWith('system.'))
      .sort((a, b) => byName(a.name, b.name))
      .map(({ name, type }) => ({ name, type: type === 'view' ? 'view' : 'table' }));
  },

  getColumns(database, table) {
    const read = async () => {
      const { schema } = await analyseSchema(this, { database, collection: table }, 'small');
      return schemaColumns(schema);
    };
    const columns = (lastColumns.get(this) ?? Promise.resolve()).then(read, read);
    lastColumns.set(this, columns);
    return columns;
  },

  async getIndexes(database, table) {
    const { indexes } = await listIndexes(this, { database, collection: table });
    return indexes.map(({ name, keys, isUnique, partialFilterEjson }) => ({
      name,
      columns: keys.map(({ field }) => field),
      unique: isUnique || name === '_id_',
      type: keys.find(({ direction }) => !/^-?\d/.test(direction))?.direction ?? 'btree',
      descending: keys.map(({ direction }) => direction.startsWith('-')),
      ...(partialFilterEjson !== undefined && { predicate: partialFilterEjson })
    }));
  },

  /** The host asks for this one itself, outside the ops, so nothing has refused it on a read-only connection yet. */
  async dropDatabase(name) {
    if (this.isReadOnly) {
      throw Object.assign(new Error('This connection is read-only.'), {
        code: READ_ONLY_CODE
      });
    }
    if (mongoSystemDatabases.includes(name)) {
      throw mongoError('MONGO_UNSUPPORTED', `The server itself needs the database "${name}".`);
    }
    await this.runStoppable((client, run) =>
      client.db(name).command({ dropDatabase: 1 }, run.options())
    );
  }
};
