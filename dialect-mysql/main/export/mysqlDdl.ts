import { mapMysqlToPostgresDefault, mapMysqlToPostgresType } from './postgresTypeMap';
import { sortMysqlViewsByDependency, sortMysqlViewsWithDefinitions } from './mysqlViewOrder';
import {
  connectionServerVersion,
  quoteBacktick,
  quoteDouble,
  type DatabaseAdapter,
  type WarnFn
} from '@host/main/dialects';

/** Whether a MySQL-dialect connection is a MariaDB server. */
export async function checkIsMariaDB(
  adapter: DatabaseAdapter,
  connectionId?: string
): Promise<boolean> {
  if (
    'isMariaDB' in adapter &&
    typeof (adapter as { isMariaDB?: boolean }).isMariaDB === 'boolean'
  ) {
    if ((adapter as { isMariaDB: boolean }).isMariaDB) return true;
  }
  if (connectionId && connectionServerVersion(connectionId)?.toLowerCase().includes('mariadb')) {
    return true;
  }
  if (
    'isMariaDBServer' in adapter &&
    typeof (adapter as { isMariaDBServer?: () => Promise<boolean> }).isMariaDBServer === 'function'
  ) {
    return (adapter as { isMariaDBServer: () => Promise<boolean> }).isMariaDBServer();
  }
  if (typeof adapter.getVersion === 'function') {
    try {
      const v = await adapter.getVersion();
      return `${v}`.toLowerCase().includes('mariadb');
    } catch {
      return false;
    }
  }
  return false;
}

/** The collation names a MySQL server knows (empty when it cannot be asked: every candidate then counts as unknown). */
export async function loadMysqlCollations(adapter: DatabaseAdapter): Promise<Set<string>> {
  try {
    const res = await adapter.query<{ [key: string]: unknown }>(
      'SELECT COLLATION_NAME FROM information_schema.COLLATIONS',
      []
    );
    return new Set(res.rows.map(r => String(Object.values(r)[0]).toLowerCase()));
  } catch {
    return new Set();
  }
}

/** `SHOW CREATE TABLE`, with MariaDB's database-qualified sequence defaults made portable. */
export async function buildMysqlTableDdl(
  source: DatabaseAdapter,
  database: string,
  table: string
): Promise<string> {
  const res = await source.query<{ 'Create Table': string }>(
    `SHOW CREATE TABLE ${source.quoteIdentifier(database)}.${source.quoteIdentifier(table)}`
  );
  let ddl = res.rows[0]?.['Create Table'] + ';';
  // MariaDB qualifies a sequence default with the source database: drop that qualifier so the
  // table can be created in any destination database.
  const dbEsc = database.replace(/`/g, '``').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  ddl = ddl.replace(new RegExp(`nextval\\s*\\(\\s*\`${dbEsc}\`\\s*\\.\\s*`, 'gi'), 'nextval(');
  return ddl;
}

/** MySQL → PostgreSQL `CREATE TABLE` (type-mapped columns, PK, indexes). */
export async function buildMysqlToPostgresTableDdl(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<string> {
  const columns = await source.getColumns(database, table);
  const q = quoteDouble;
  const lines: string[] = [];

  for (const col of columns) {
    // Never uppercase the full type string: it corrupts types that carry string content.
    const colType = mapMysqlToPostgresType(col.type);
    let line = `  ${q(col.name)} ${colType}`;
    if (!col.nullable) {
      line += ' NOT NULL';
    }
    if (col.defaultValue !== undefined && col.defaultValue !== null) {
      line += ` DEFAULT ${mapMysqlToPostgresDefault(col.defaultValue, colType)}`;
    }
    lines.push(line);
  }

  const pkCols = columns.filter(c => c.isPrimaryKey);
  if (pkCols.length > 0) {
    lines.push(`  PRIMARY KEY (${pkCols.map(c => q(c.name)).join(', ')})`);
  }

  let ddl = `CREATE TABLE ${quoteDouble(schema)}.${q(table)} (\n${lines.join(',\n')}\n);`;

  const indexes = await source.getIndexes(database, table);
  for (const idx of indexes) {
    if (idx.name.endsWith('_pkey') || idx.name === 'PRIMARY') continue;
    const keyword = idx.unique ? 'UNIQUE INDEX' : 'INDEX';
    const cols = idx.columns.map(c => q(c)).join(', ');
    ddl += `\nCREATE ${keyword} ${q(idx.name)} ON ${quoteDouble(schema)}.${q(table)} (${cols});`;
  }

  return ddl;
}

/** MariaDB `CREATE SEQUENCE IF NOT EXISTS …` from `SHOW CREATE SEQUENCE` (no trailing `;`). */
export async function buildMysqlSequenceDdl(
  adapter: DatabaseAdapter,
  database: string,
  sequenceName: string
): Promise<string> {
  const sql = `SHOW CREATE SEQUENCE ${quoteBacktick(database)}.${quoteBacktick(sequenceName)}`;
  const res = await adapter.query<Record<string, unknown>>(sql, [], database);
  const row = res.rows[0];
  if (!row) {
    throw new Error(`Sequence \`${sequenceName}\` not found`);
  }
  const rawDdl = (row['Create Table'] || row['Create Sequence'] || Object.values(row)[1]) as string;
  if (!rawDdl) {
    throw new Error(`Could not read DDL for sequence \`${sequenceName}\``);
  }
  return rawDdl.replace(
    /^\s*CREATE\s+SEQUENCE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i,
    'CREATE SEQUENCE IF NOT EXISTS '
  );
}

/** A MariaDB sequence's next value, as an integer string. */
export async function getMysqlSequenceCurrentValue(
  adapter: DatabaseAdapter,
  database: string,
  sequenceName: string
): Promise<string | undefined> {
  const sql = `SELECT next_not_cached_value FROM ${quoteBacktick(database)}.${quoteBacktick(sequenceName)}`;
  const res = await adapter.query<{ next_not_cached_value: number | string }>(sql, [], database);
  const value = res.rows[0]?.next_not_cached_value;
  if (value === undefined || value === null) return undefined;
  // The value is written into a SETVAL statement: only an integer may get there.
  const text = String(value);
  if (!/^-?\d+$/.test(text)) {
    throw new Error(`Unexpected current value "${text}" for sequence \`${sequenceName}\``);
  }
  return text;
}

/** Views in dependency order: `VIEW_TABLE_USAGE` (MySQL 8), else the view definitions (MariaDB, MySQL 5.7). */
export async function sortMysqlViews<T extends { schema: string; name: string }>(
  adapter: DatabaseAdapter,
  database: string,
  views: T[],
  warn: WarnFn,
  isMariaDB: boolean
): Promise<T[]> {
  if (views.length <= 1) return views;
  if (!isMariaDB) {
    try {
      const sql = `
        SELECT
          VIEW_NAME as viewName,
          TABLE_NAME as tableName,
          VIEW_SCHEMA as viewSchema,
          TABLE_SCHEMA as tableSchema
        FROM information_schema.VIEW_TABLE_USAGE
        WHERE VIEW_SCHEMA = ?
      `;
      const res = await adapter.query<{
        viewName: string;
        tableName: string;
        viewSchema: string;
        tableSchema: string;
      }>(sql, [database], database);
      return sortMysqlViewsByDependency(views, res.rows);
    } catch {
      // Fall through to information_schema.VIEWS
    }
  }

  try {
    const sql = `
      SELECT
        TABLE_NAME as viewName,
        VIEW_DEFINITION as viewDefinition
      FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ?
    `;
    const res = await adapter.query<{
      viewName: string;
      viewDefinition: string | null;
    }>(sql, [database], database);
    return sortMysqlViewsWithDefinitions(views, database, res.rows, warn);
  } catch (err) {
    warn('sortMysqlViews', err);
    return views;
  }
}
