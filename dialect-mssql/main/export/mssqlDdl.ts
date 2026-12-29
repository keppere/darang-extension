import type {
  CheckConstraintDefinition,
  ColumnDefinition,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { buildMssqlPreviewSQL } from '@ext/dialect-mssql/shared/mssqlDdl';
import { fkKey, quoteBracket, topoSortTables, type DatabaseAdapter } from '@host/main/dialects';

/** SQL Server `CREATE TABLE` (and its indexes) built from the catalog, ending in `GO`. FKs are added later. */
export async function buildMssqlTableDdl(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<string> {
  const columns = await source.getColumns(database, table, schema);
  const indexes = await source.getIndexes(database, table, schema);
  const checks = source.getCheckConstraints
    ? await source.getCheckConstraints(database, table, schema)
    : [];

  const pkCols = new Set(columns.filter(c => c.isPrimaryKey).map(c => c.name));
  const nonPkIndexes: IndexDefinition[] = indexes
    .filter(idx => {
      if (idx.isPrimaryKey || /^pk_/i.test(idx.name) || idx.name === 'PRIMARY') {
        return false;
      }
      if (
        idx.unique &&
        idx.columns.length === pkCols.size &&
        idx.columns.every(c => pkCols.has(c))
      ) {
        return false;
      }
      return true;
    })
    .map(idx => ({
      name: idx.name,
      columns: idx.columns,
      unique: idx.unique,
      isPrimary: false,
      indexType: (idx.type as IndexDefinition['indexType']) || 'NONCLUSTERED',
      predicate: idx.predicate ?? idx.filterDefinition,
      includeColumns: idx.includeColumns,
      descending: idx.descending,
      isPrimaryXml: idx.isPrimaryXml,
      isUniqueConstraint: idx.isUniqueConstraint,
      createOptions: idx.createOptions
    }));
  // The primary key's own name and clustering travel with the definition (see the builder).
  const pkIndex = indexes.find(i => i.isPrimaryKey);
  const pkIndexDef: IndexDefinition[] = pkIndex
    ? [
        {
          name: pkIndex.name,
          columns: pkIndex.columns,
          unique: true,
          isPrimary: true,
          indexType: (pkIndex.type as IndexDefinition['indexType']) || 'CLUSTERED'
        }
      ]
    : [];

  const colDefs: ColumnDefinition[] = columns
    .filter(c => !c.isPeriodColumn)
    .map(c => ({
      name: c.name,
      type: c.type,
      nullable: c.nullable,
      defaultValue: c.defaultValue,
      defaultConstraintName: c.defaultConstraintName,
      // Always written: in a database with another default the text would turn into question marks.
      collation: c.collation,
      isPrimaryKey: c.isPrimaryKey,
      isAutoIncrement: c.isAutoIncrement,
      identitySeed: c.identitySeed,
      identityIncrement: c.identityIncrement,
      isUnique: c.isUnique ?? false,
      comment: c.comment,
      isGenerated: c.isGenerated,
      generationExpression: c.generationExpression,
      generationType: c.generationType
    }));

  const checkDefs: CheckConstraintDefinition[] = checks.map(c => ({
    name: c.name,
    expression: c.expression,
    enforced: true
  }));

  const tableDef: TableDefinition = {
    name: table,
    schema: schema || 'dbo',
    columns: colDefs,
    indexes: [...pkIndexDef, ...nonPkIndexes],
    foreignKeys: [], // Foreign keys are deferred and emitted after all data
    checks: checkDefs
  };

  const ddl = buildMssqlPreviewSQL(tableDef, 'create', undefined, schema || 'dbo');
  return ddl.trim() + '\nGO';
}

/**
 * T-SQL `CREATE SEQUENCE` for a SQL Server sequence, carrying its current position: the new
 * sequence starts at the next value the source would hand out (or its start value if it was
 * never used), so no separate "set value" step exists as on PostgreSQL.
 */
export async function buildMssqlSequenceDdl(
  adapter: DatabaseAdapter,
  database: string,
  schema: string,
  name: string
): Promise<string> {
  const q = quoteBracket;
  const res = await adapter.query<{
    data_type: string;
    start_value: string;
    increment_by: string;
    minimum_value: string;
    maximum_value: string;
    is_cycling: boolean;
    is_cached: boolean;
    cache_size: number | null;
    current_value: string;
    last_used_value: string | null;
  }>(
    `SELECT TYPE_NAME(sq.user_type_id) AS data_type, CAST(sq.start_value AS VARCHAR(64)) AS start_value,
            CAST(sq.increment AS VARCHAR(64)) AS increment_by, CAST(sq.minimum_value AS VARCHAR(64)) AS minimum_value,
            CAST(sq.maximum_value AS VARCHAR(64)) AS maximum_value, sq.is_cycling, sq.is_cached, sq.cache_size,
            CAST(sq.current_value AS VARCHAR(64)) AS current_value, CAST(sq.last_used_value AS VARCHAR(64)) AS last_used_value
     FROM sys.sequences sq WHERE sq.schema_id = SCHEMA_ID(@__p1) AND sq.name = @__p2`,
    [schema, name],
    database
  );
  const r = res.rows[0];
  const target = `${q(schema)}.${q(name)}`;
  if (!r) return `CREATE SEQUENCE ${target};`;
  let start = BigInt(r.start_value);
  if (r.last_used_value != null) {
    const next = BigInt(r.current_value) + BigInt(r.increment_by);
    // Past the end of a non-cycling sequence there is no next value: keep the last one.
    start =
      next > BigInt(r.maximum_value) || next < BigInt(r.minimum_value)
        ? BigInt(r.current_value)
        : next;
  }
  return (
    `CREATE SEQUENCE ${target} AS ${r.data_type} START WITH ${start} INCREMENT BY ${r.increment_by} ` +
    `MINVALUE ${r.minimum_value} MAXVALUE ${r.maximum_value} ${r.is_cycling ? 'CYCLE' : 'NO CYCLE'} ` +
    (r.is_cached ? (r.cache_size ? `CACHE ${r.cache_size}` : 'CACHE') : 'NO CACHE') +
    ';'
  );
}

/** Objects in `sys.sql_expression_dependencies` order (catalog order when that cannot be read). */
export async function sortMssqlObjectsByDependency<T extends { schema: string; name: string }>(
  adapter: DatabaseAdapter,
  database: string,
  objects: T[]
): Promise<T[]> {
  if (objects.length <= 1) return objects;
  try {
    const sql = `
      SELECT
        OBJECT_SCHEMA_NAME(referencing_id) AS referencing_schema,
        OBJECT_NAME(referencing_id) AS referencing_name,
        referenced_schema_name,
        referenced_entity_name
      FROM sys.sql_expression_dependencies
      WHERE referenced_id IS NOT NULL;
    `;
    const res = await adapter.query<{
      referencing_schema: string | null;
      referencing_name: string;
      referenced_schema_name: string | null;
      referenced_entity_name: string;
    }>(sql, [], database);

    const deps = new Map<string, Set<string>>();
    for (const row of res.rows) {
      const fromKey = fkKey(row.referencing_schema || 'dbo', row.referencing_name);
      const toKey = fkKey(row.referenced_schema_name || 'dbo', row.referenced_entity_name);
      let set = deps.get(fromKey);
      if (!set) {
        set = new Set();
        deps.set(fromKey, set);
      }
      set.add(toKey);
    }
    return topoSortTables(objects, deps);
  } catch {
    // Note: if sys.sql_expression_dependencies query fails, retain catalog creation order
    return objects;
  }
}

/** `CREATE OR ALTER VIEW … GO` for a dump (and for a live SQL Server target, after `stripGo`). */
export async function buildMssqlViewDdl(
  source: DatabaseAdapter,
  database: string,
  viewName: string,
  schema: string
): Promise<string> {
  const viewDef = await source.getView(database, viewName, schema);
  const q = quoteBracket;
  const qView = `${q(schema || 'dbo')}.${q(viewDef.name)}`;
  const binding = viewDef.schemaBinding ? ' WITH SCHEMABINDING' : '';
  // T-SQL has a single CHECK OPTION (no CASCADED/LOCAL).
  const check = viewDef.checkOption && viewDef.checkOption !== 'NONE' ? ' WITH CHECK OPTION' : '';
  return `CREATE OR ALTER VIEW ${qView}${binding} AS\n${viewDef.body}${check};\nGO`;
}

/** `CREATE OR ALTER TRIGGER … GO`: the stored text when there is one, else rebuilt from the fields. */
export async function buildMssqlTriggerDdl(
  source: DatabaseAdapter,
  database: string,
  triggerName: string,
  schema: string
): Promise<string> {
  const trgDef = await source.getTrigger(database, triggerName, schema);
  if (trgDef.rawSql) {
    const trimmed = trgDef.rawSql.trim();
    const altered = trimmed.replace(
      /^((?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*CREATE)\s+TRIGGER\b/i,
      '$1 OR ALTER TRIGGER'
    );
    return altered.endsWith(';') ? altered + '\nGO' : altered + ';\nGO';
  }
  const q = quoteBracket;
  const qTrg = `${q(schema || 'dbo')}.${q(trgDef.name)}`;
  const qTbl = `${q(schema || 'dbo')}.${q(trgDef.table)}`;
  const eventsStr = (trgDef.events || [trgDef.event]).join(', ');
  return `CREATE OR ALTER TRIGGER ${qTrg} ON ${qTbl} ${trgDef.timing} ${eventsStr}\nAS\n${trgDef.body};\nGO`;
}
