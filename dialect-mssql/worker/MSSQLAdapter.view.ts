// ──────────────────────────────────────────────
// MSSQLAdapter — View management: getView, createOrReplaceView, dropView.
// ──────────────────────────────────────────────

import type { IndexDefinition, ObjectSaveResult, ViewDefinition } from '@shared/types/query.types';
import type { MSSQLAdapter } from './MSSQLAdapter';
import { resolvePhysicalDatabase, resolveSchema } from './MSSQLAdapter.schema';
import { runAtomically } from './mssqlTransaction';
import { readModule, type StoredModule } from '@ext/dialect-mssql/shared/mssqlModule';
import { buildIndexCreateSQL, renameObjectSql } from '@ext/dialect-mssql/shared/mssqlDdl';

export interface MSSQLAdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(
    database: string,
    definition: ViewDefinition,
    schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
}

/** The SELECT of a stored view, without its `WITH CHECK OPTION`. */
export function extractViewBody(raw: string): string {
  return readModule(raw, 'view')
    .body.replace(/\s+WITH\s+CHECK\s+OPTION\s*;?$/i, '')
    .replace(/;+$/, '')
    .trim();
}

async function storedView(
  adapter: MSSQLAdapter,
  targetDb: string,
  name: string,
  schema: string
): Promise<StoredModule> {
  const res = await adapter.query<{ definition: string | null }>(
    'SELECT m.definition FROM sys.sql_modules m WHERE m.object_id = OBJECT_ID(@__p1);',
    [`${adapter.quoteIdentifier(schema)}.${adapter.quoteIdentifier(name)}`],
    targetDb
  );
  const definition = res.rows[0]?.definition;
  if (!definition) throw new Error(`View "${name}" not found, or its definition is encrypted.`);
  return readModule(definition, 'view');
}

function viewSql(definition: ViewDefinition, qualifiedName: string, stored?: StoredModule): string {
  const kept = stored?.options.filter(option => !/^schemabinding$/i.test(option)) ?? [];
  const options = [...(definition.schemaBinding ? ['SCHEMABINDING'] : []), ...kept];
  const withOptions = options.length > 0 ? ` WITH ${options.join(', ')}` : '';
  const columns = stored?.columns ? ` ${stored.columns}` : '';
  const body = definition.body.trim().replace(/;+$/, '');
  const checkOption =
    definition.checkOption && definition.checkOption !== 'NONE' ? '\nWITH CHECK OPTION' : '';
  return `${stored?.before ?? ''}CREATE OR ALTER VIEW ${qualifiedName}${columns}${withOptions} AS\n${body}${checkOption};`;
}

export const mssqlAdapterViewMixin: MSSQLAdapterViewMixin = {
  async getView(
    this: MSSQLAdapter,
    database: string,
    viewName: string,
    schema?: string
  ): Promise<ViewDefinition> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);

    const sql = `
      SELECT
        v.name,
        s.name AS schema_name,
        m.definition,
        m.is_schema_bound,
        v.with_check_option
      FROM sys.views v
      JOIN sys.schemas s ON s.schema_id = v.schema_id
      LEFT JOIN sys.sql_modules m ON m.object_id = v.object_id
      WHERE v.name = @__p1 AND s.name = @__p2;
    `;

    const res = await this.query<{
      name: string;
      schema_name: string;
      definition: string | null;
      is_schema_bound: boolean | number;
      with_check_option: boolean | number;
    }>(sql, [viewName, targetSchema], targetDb);

    const row = res.rows[0];
    if (!row) {
      throw new Error(`View "${viewName}" not found`);
    }

    if (row.definition === null || row.definition === undefined) {
      throw new Error(`View "${viewName}" definition is encrypted and unavailable.`);
    }

    const body = extractViewBody(row.definition);
    const checkOption = row.with_check_option ? 'CASCADED' : 'NONE';
    const schemaBinding = Boolean(row.is_schema_bound);

    return {
      name: viewName,
      body,
      checkOption,
      schemaBinding
    };
  },

  async createOrReplaceView(
    this: MSSQLAdapter,
    database: string,
    definition: ViewDefinition,
    schema?: string,
    originalName?: string
  ): Promise<ObjectSaveResult> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const schemaAndName = `${this.quoteIdentifier(targetSchema)}.${this.quoteIdentifier(definition.name)}`;
    if (!originalName) {
      await this.query(viewSql(definition, schemaAndName), [], targetDb);
      return { warnings: [] };
    }

    const stored = await storedView(this, targetDb, originalName, targetSchema);
    const indexes = await this.getIndexes(database, originalName, targetSchema);
    if (indexes.length > 0 && !definition.schemaBinding) {
      throw new Error(
        `The view "${originalName}" has indexes, and SQL Server allows those only WITH SCHEMABINDING. Drop its indexes first, or keep schema binding on.`
      );
    }
    const isRenamed = originalName !== definition.name;
    const statements = [
      ...(isRenamed ? [renameObjectSql(targetSchema, originalName, definition.name)] : []),
      viewSql(definition, schemaAndName, stored),
      // The server drops the indexes of a view that is altered.
      ...indexes.map(index =>
        buildIndexCreateSQL(
          {
            ...index,
            isPrimary: false,
            indexType: index.type as IndexDefinition['indexType'],
            predicate: index.filterDefinition
          },
          schemaAndName
        )
      )
    ];
    await runAtomically(this, targetDb, async () => {
      for (const sql of statements) await this.query(sql, [], targetDb);
    });
    return { warnings: [], ...(isRenamed && { isRenamed }) };
  },

  async dropView(
    this: MSSQLAdapter,
    database: string,
    viewName: string,
    schema?: string
  ): Promise<void> {
    const targetDb = resolvePhysicalDatabase(database);
    const targetSchema = resolveSchema(database, schema);
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndName = `${q(targetSchema)}.${q(viewName)}`;

    await this.query(`DROP VIEW ${schemaAndName};`, [], targetDb);
  }
};
