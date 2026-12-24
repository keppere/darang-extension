// ──────────────────────────────────────────────
// MongoAdapter — databases, collections and views.
// ──────────────────────────────────────────────

import type { ColumnInfo, TableInfo } from '@shared/types/query.types';
import type { MongoAdapter } from './MongoAdapter';
import { sampleFields } from './mongoFieldSample';

export interface MongoAdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getTables(database: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string): Promise<ColumnInfo[]>;
}

const byName = (a: string, b: string) => a.localeCompare(b);

export const mongoAdapterSchemaMixin: MongoAdapterSchemaMixin & ThisType<MongoAdapter> = {
  async getDatabases() {
    // `authorizedDatabases` lets a user without the `listDatabases` privilege see the ones they can use.
    const { databases } = await this.run(client =>
      client.db('admin').admin().listDatabases({ nameOnly: true, authorizedDatabases: true })
    );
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

  async getColumns(database, table) {
    // One collection at a time: opening a wide database must not sample all of it at once.
    const sample = this.sampling.then(() =>
      this.run(client => sampleFields(client.db(this.databaseFor(database)), table))
    );
    this.sampling = sample.catch(() => undefined);
    return sample;
  }
};
