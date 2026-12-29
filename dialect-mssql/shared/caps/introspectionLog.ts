import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const mssqlIntrospectionLog: CapsInput<'introspectionLog'> = {
  introspectionLogSql(kind, { schema, table }) {
    const sch = schema ?? 'dbo';
    if (kind === 'tables')
      return `SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID('${sch}');`;
    if (kind === 'columns') {
      return `SELECT c.name FROM sys.columns c JOIN sys.tables t ON t.object_id = c.object_id WHERE t.schema_id = SCHEMA_ID('${sch}') AND t.name = '${table}';`;
    }
    return `SELECT i.name FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id WHERE t.schema_id = SCHEMA_ID('${sch}') AND t.name = '${table}';`;
  },
  listDatabasesLogText:
    "SELECT name FROM sys.databases WHERE state_desc = 'ONLINE' AND HAS_DBACCESS(name) = 1 ORDER BY name;"
};
