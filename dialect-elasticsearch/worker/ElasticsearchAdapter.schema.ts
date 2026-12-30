// ──────────────────────────────────────────────
// ElasticsearchAdapter — Schema inspection: databases (synthetic single cluster),
// tables (indices from _cat/indices), columns (flattened mapping properties),
// primary keys (synthetic _id), indexes ([]), foreign keys ([]).
// ──────────────────────────────────────────────

import type { TableInfo, ColumnInfo, IndexInfo, ForeignKeyInfo } from '@shared/types/query.types';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { ALIAS_ENGINE, DATA_STREAM_ENGINE } from '@ext/dialect-elasticsearch/shared/tableKinds';
import { documentCounts } from './documentCounts';

export interface ElasticsearchAdapterSchemaMixin {
  getDatabases(): Promise<string[]>;
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
  getTables(database: string, schema?: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>;
  getIndexes(database: string, table: string, schema?: string): Promise<IndexInfo[]>;
  getPrimaryKeys(database: string, table: string, schema?: string): Promise<string[]>;
  getForeignKeys(database: string, table: string, schema?: string): Promise<ForeignKeyInfo[]>;
}

/** One field of an index mapping, as `GET /<index>/_mapping` returns it. */
interface EsMappingField {
  type?: string;
  properties?: Record<string, unknown>;
  fields?: Record<string, unknown>;
}

function isMappingField(value: unknown): value is EsMappingField {
  return typeof value === 'object' && value !== null;
}

function flattenProperties(
  properties: Record<string, unknown>,
  prefix = ''
): Array<{ name: string; type: string }> {
  const result: Array<{ name: string; type: string }> = [];

  for (const [key, value] of Object.entries(properties)) {
    const fullName = prefix ? `${prefix}.${key}` : key;
    if (isMappingField(value)) {
      const isNested = value.type === 'nested';
      if (isNested) {
        // Nested fields are addressable as a column in their own right (ES SQL
        // allows selecting the object itself), not just through their children.
        result.push({ name: fullName, type: 'nested' });
      }
      if (value.properties && typeof value.properties === 'object') {
        result.push(...flattenProperties(value.properties, fullName));
      } else if (!isNested) {
        const type = typeof value.type === 'string' ? value.type : 'object';
        result.push({ name: fullName, type });
      }

      // Traverse multi-fields (e.g. title.keyword, title.autocomplete)
      if (value.fields && typeof value.fields === 'object') {
        for (const [subKey, subVal] of Object.entries(value.fields)) {
          if (isMappingField(subVal)) {
            const subType = subVal.type || 'keyword';
            result.push({ name: `${fullName}.${subKey}`, type: subType });
          }
        }
      }
    } else {
      result.push({ name: fullName, type: 'keyword' });
    }
  }

  return result;
}

export const elasticsearchAdapterSchemaMixin: ElasticsearchAdapterSchemaMixin = {
  async getDatabases(this: ElasticsearchAdapter): Promise<string[]> {
    // ES has no per-connection database switch; return a single synthetic entry named after
    // the cluster (or the configured database name if provided, or 'elasticsearch').
    return [this.clusterName || this.config?.database || 'elasticsearch'];
  },

  async getCollations(): Promise<string[]> {
    return [];
  },

  async createDatabase(_name: string, _collation?: string): Promise<void> {
    throw new Error('Elasticsearch does not support creating databases via SQL.');
  },

  async dropDatabase(_name: string): Promise<void> {
    throw new Error('Elasticsearch does not support dropping databases via SQL.');
  },

  async editDatabase(_oldName: string, _newName: string, _collation?: string): Promise<void> {
    throw new Error('Elasticsearch does not support renaming databases via SQL.');
  },

  async getTables(
    this: ElasticsearchAdapter,
    _database: string,
    _schema?: string
  ): Promise<TableInfo[]> {
    const client = this.requireClient();
    const indices = await client.cat.indices({ format: 'json' });

    const tables: TableInfo[] = indices
      .map(r => {
        const name = r.index || r.i || '';
        const docCountStr = r['docs.count'] ?? r.docsCount ?? undefined;
        const rowCount = docCountStr ? Number(docCountStr) : undefined;
        const size = r['store.size'] ?? r.storeSize ?? undefined;

        return {
          name,
          type: 'table' as const,
          rowCount: rowCount !== undefined && !isNaN(rowCount) ? rowCount : undefined,
          size: size || undefined
        };
      })
      .filter(t => t.name.length > 0 && !t.name.startsWith('.'));

    // Include aliases (e.g. filtered aliases or routing aliases)
    try {
      const aliases = await client.cat.aliases({ format: 'json' });
      const indexMap = new Map(tables.map(t => [t.name, t]));
      const seenAliases = new Set<string>();

      for (const a of aliases) {
        const aliasName = a.alias;
        if (
          !aliasName ||
          aliasName === '-' ||
          seenAliases.has(aliasName) ||
          indexMap.has(aliasName) ||
          aliasName.startsWith('.')
        ) {
          continue;
        }
        seenAliases.add(aliasName);
        tables.push({
          name: aliasName,
          type: 'table' as const,
          engine: ALIAS_ENGINE,
          size: a.index ? indexMap.get(a.index)?.size : undefined
        });
      }
    } catch {
      // Best-effort aliases discovery
    }

    // Include data streams if supported
    try {
      const dsRes = await client.indices.getDataStream();
      if (dsRes?.data_streams) {
        for (const ds of dsRes.data_streams) {
          if (!tables.some(t => t.name === ds.name)) {
            tables.push({
              name: ds.name,
              type: 'table' as const,
              engine: DATA_STREAM_ENGINE
            });
          }
        }
      }
    } catch {
      // Best-effort data streams discovery
    }

    try {
      const counts = await documentCounts(
        client,
        tables.map(table => table.name)
      );
      for (const table of tables) table.rowCount = counts.get(table.name) ?? table.rowCount;
    } catch {
      // A user without the right to search still gets the list, with the counts of `_cat/indices`.
    }

    return tables.sort((a, b) => a.name.localeCompare(b.name));
  },

  async getColumns(
    this: ElasticsearchAdapter,
    _database: string,
    table: string,
    _schema?: string
  ): Promise<ColumnInfo[]> {
    const client = this.requireClient();
    const mappingRes = await client.indices.getMapping({ index: table });

    const indexMapping = mappingRes[table] || Object.values(mappingRes)[0];
    const properties = indexMapping?.mappings?.properties || {};
    const flattened = flattenProperties(properties);

    const cols: ColumnInfo[] = [
      {
        name: '_id',
        type: 'keyword',
        nullable: false,
        isPrimaryKey: true,
        isAutoIncrement: false
      },
      ...flattened.map(f => ({
        name: f.name,
        type: f.type,
        nullable: true,
        isPrimaryKey: false,
        isAutoIncrement: false
      }))
    ];

    return cols;
  },

  async getIndexes(
    this: ElasticsearchAdapter,
    _database: string,
    _table: string,
    _schema?: string
  ): Promise<IndexInfo[]> {
    // ES has no secondary-index concept distinct from the index itself.
    return [];
  },

  async getPrimaryKeys(
    this: ElasticsearchAdapter,
    _database: string,
    _table: string,
    _schema?: string
  ): Promise<string[]> {
    // Every document in Elasticsearch carries a unique synthetic PK on _id.
    return ['_id'];
  },

  async getForeignKeys(
    this: ElasticsearchAdapter,
    _database: string,
    _table: string,
    _schema?: string
  ): Promise<ForeignKeyInfo[]> {
    // ES has no foreign keys.
    return [];
  }
};
