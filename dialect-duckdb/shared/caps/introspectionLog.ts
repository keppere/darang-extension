import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const duckdbIntrospectionLog: CapsInput<'introspectionLog'> = {
  introspectionLogSql(kind, { database, schema, table }) {
    const scope = `database_name = '${database}' AND schema_name = '${schema ?? 'main'}'`;
    if (kind === 'tables') return `SELECT table_name FROM duckdb_tables() WHERE ${scope};`;
    if (kind === 'columns') {
      return `SELECT column_name FROM duckdb_columns() WHERE ${scope} AND table_name = '${table}';`;
    }
    return `SELECT index_name FROM duckdb_indexes() WHERE ${scope} AND table_name = '${table}';`;
  },
  listDatabasesLogText:
    'SELECT database_name FROM duckdb_databases() WHERE NOT internal ORDER BY database_name;'
};
