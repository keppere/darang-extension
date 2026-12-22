// ──────────────────────────────────────────────
// ElasticsearchAdapter — Table DDL (unsupported via this interface; an Elasticsearch index
// is created/altered through its own mapping API, not SQL-shaped CREATE/ALTER TABLE).
// ──────────────────────────────────────────────

import type { TableDefinition } from '@shared/types/query.types';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';

export interface ElasticsearchAdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
}

export const elasticsearchAdapterTableMixin: ElasticsearchAdapterTableMixin = {
  async createTable(
    _database: string,
    _definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    throw new Error(
      'Elasticsearch indices are created and mapped through the Elasticsearch API, not this editor.'
    );
  },

  async dropTable(
    this: ElasticsearchAdapter,
    _database: string,
    table: string,
    _schema?: string
  ): Promise<void> {
    const client = this.requireClient();

    /* getTables() (ElasticsearchAdapter.schema.ts) lists indices, aliases, and data
       streams side by side as plain 'table' rows, so `table` here isn't necessarily
       a concrete index name. Elasticsearch's delete-index API resolves an alias
       argument to its underlying index and deletes THAT — a single-index alias
       named e.g. "active_products" would silently destroy the real
       "ecommerce_catalog" index behind it, not just the alias. Data streams hit a
       different failure mode: `indices.delete` rejects them outright and requires
       their own delete API. Both need to be checked and routed correctly before
       falling through to an ordinary index delete. */
    // A cluster that rejects the alias lookup is treated as "not an alias": the delete below reports the real error.
    const isAlias = await client.indices.existsAlias({ name: table }).catch(() => false);
    if (isAlias) {
      await client.indices.deleteAlias({ index: '_all', name: table });
      return;
    }

    // Clusters without data streams (or a missing one) fail this lookup: fall through to a plain index delete.
    const dataStream = await client.indices.getDataStream({ name: table }).catch(() => null);
    if (dataStream?.data_streams?.length) {
      await client.indices.deleteDataStream({ name: table });
      return;
    }

    await client.indices.delete({ index: table });
  },

  async editTable(
    _database: string,
    _oldName: string,
    _definition: TableDefinition,
    _schema?: string
  ): Promise<void> {
    throw new Error(
      'Elasticsearch index mappings are edited through the Elasticsearch API, not this editor.'
    );
  }
};
