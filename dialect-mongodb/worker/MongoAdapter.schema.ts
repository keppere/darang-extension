// ──────────────────────────────────────────────
// MongoAdapter — databases, collections and views.
// ──────────────────────────────────────────────

import type { TableInfo } from '@shared/types/query.types';
import type { MongoAdapter } from './MongoAdapter';
import { listDatabases } from './MongoAdapter.core';

export interface MongoAdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getTables(database: string): Promise<TableInfo[]>;
}

const byName = (a: string, b: string) => a.localeCompare(b);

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
  }
};
