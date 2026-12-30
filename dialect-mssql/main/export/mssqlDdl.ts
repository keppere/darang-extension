import type {
  CheckConstraintDefinition,
  ColumnDefinition,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { buildMssqlPreviewSQL } from '@ext/dialect-mssql/shared/mssqlDdl';
import { readModule, type StoredModule } from '@ext/dialect-mssql/shared/mssqlModule';
import { mssqlTablePartitioning } from './mssqlPartitions';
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
  const afterRows = new Set(
    (await untrustedChecks(source, database, schema || 'dbo', table)).map(check => check.name)
  );
  const partitioning = await mssqlTablePartitioning(source, database, schema || 'dbo', table);
  const storageOf = (index: string) =>
    partitioning?.undividedIndexes.has(index) ? 'ON [PRIMARY]' : undefined;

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
      createOptions: idx.createOptions ?? storageOf(idx.name)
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
          indexType: (pkIndex.type as IndexDefinition['indexType']) || 'CLUSTERED',
          createOptions: storageOf(pkIndex.name)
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

  const checkDefs: CheckConstraintDefinition[] = checks
    .filter(c => !afterRows.has(c.name))
    .map(c => ({ name: c.name, expression: c.expression, enforced: true }));

  const { rows } = await source.query<{ comment: string | null }>(
    `SELECT CAST(value AS NVARCHAR(MAX)) AS comment FROM sys.extended_properties
      WHERE class = 1 AND minor_id = 0 AND name = N'MS_Description' AND major_id = OBJECT_ID(@__p1)`,
    [`${quoteBracket(schema || 'dbo')}.${quoteBracket(table)}`],
    database
  );
  const tableDef: TableDefinition = {
    name: table,
    comment: rows[0]?.comment ?? undefined,
    schema: schema || 'dbo',
    columns: colDefs,
    indexes: [...pkIndexDef, ...nonPkIndexes],
    foreignKeys: [], // Foreign keys are deferred and emitted after all data
    checks: checkDefs
  };

  const ddl = buildMssqlPreviewSQL(
    tableDef,
    'create',
    undefined,
    schema || 'dbo',
    partitioning?.storedOn
  );
  return `${partitioning?.setup ?? ''}${ddl.trim()}\nGO`;
}

interface UntrustedCheck {
  name: string;
  definition: string;
  is_disabled: boolean;
  is_not_for_replication: boolean;
}

/** The checks that the rows of a table may break: added `WITH NOCHECK`, disabled, or `NOT FOR REPLICATION` (never trusted). */
async function untrustedChecks(
  source: DatabaseAdapter,
  database: string,
  schema: string,
  table: string
): Promise<UntrustedCheck[]> {
  const { rows } = await source.query<UntrustedCheck>(
    `SELECT name, definition, is_disabled, is_not_for_replication FROM sys.check_constraints
      WHERE parent_object_id = OBJECT_ID(@__p1) AND (is_not_trusted = 1 OR is_disabled = 1) ORDER BY name`,
    [`${quoteBracket(schema)}.${quoteBracket(table)}`],
    database
  );
  return rows;
}

export async function buildUntrustedChecksSql(
  source: DatabaseAdapter,
  database: string,
  schema: string,
  table: string
): Promise<string[]> {
  const target = `ALTER TABLE ${quoteBracket(schema)}.${quoteBracket(table)}`;
  const checks = await untrustedChecks(source, database, schema, table);
  return checks.flatMap(({ name, definition, is_disabled, is_not_for_replication }) => {
    const scope = is_not_for_replication ? 'NOT FOR REPLICATION ' : '';
    const add = `${target} WITH NOCHECK ADD CONSTRAINT ${quoteBracket(name)} CHECK ${scope}(${definition});`;
    return is_disabled ? [add, `${target} NOCHECK CONSTRAINT ${quoteBracket(name)};`] : [add];
  });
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

/** The view or trigger as its author wrote it: the definitions of the editors leave out what they do not show. */
async function storedModule(
  source: DatabaseAdapter,
  database: string,
  qualifiedName: string,
  kind: 'view' | 'trigger'
): Promise<StoredModule> {
  const { rows } = await source.query<{ definition: string | null }>(
    'SELECT definition FROM sys.sql_modules WHERE object_id = OBJECT_ID(@__p1)',
    [qualifiedName],
    database
  );
  const definition = rows[0]?.definition;
  if (!definition) throw new Error('Its definition is encrypted, or this login may not read it.');
  return readModule(definition, kind);
}

const withOptions = ({ options }: StoredModule): string =>
  options.length > 0 ? ` WITH ${options.join(', ')}` : '';

/** The body and the end of its batch. No `;` of ours: the last line may be a comment. */
const bodyBatch = ({ body }: StoredModule): string => `AS\n${body}\nGO`;

/** `CREATE OR ALTER VIEW … GO` for a dump (and for a live SQL Server target, after `stripGo`). */
export async function buildMssqlViewDdl(
  source: DatabaseAdapter,
  database: string,
  viewName: string,
  schema: string
): Promise<string> {
  const view = `${quoteBracket(schema || 'dbo')}.${quoteBracket(viewName)}`;
  const stored = await storedModule(source, database, view, 'view');
  const columns = stored.columns ? ` ${stored.columns}` : '';
  return `${stored.before}CREATE OR ALTER VIEW ${view}${columns}${withOptions(stored)} ${bodyBatch(stored)}`;
}

/** `CREATE OR ALTER TRIGGER … GO`. The name and the table are today's: a rename leaves the old ones in the text. */
export async function buildMssqlTriggerDdl(
  source: DatabaseAdapter,
  database: string,
  triggerName: string,
  schema: string
): Promise<string> {
  const { table, timing, event, events } = await source.getTrigger(database, triggerName, schema);
  const q = (name: string) => `${quoteBracket(schema || 'dbo')}.${quoteBracket(name)}`;
  const stored = await storedModule(source, database, q(triggerName), 'trigger');
  const replication = stored.isNotForReplication ? '\nNOT FOR REPLICATION' : '';
  return (
    `${stored.before}CREATE OR ALTER TRIGGER ${q(triggerName)} ON ${q(table)}${withOptions(stored)} ` +
    `${timing} ${(events ?? [event]).join(', ')}${replication}\n${bodyBatch(stored)}`
  );
}
