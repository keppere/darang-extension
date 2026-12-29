import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const postgresIntrospectionLog: CapsInput<'introspectionLog'> = {
  introspectionLogSql(kind, { schema, table }) {
    const sch = schema ?? 'public';
    if (kind === 'tables') {
      return `SELECT table_name FROM information_schema.tables WHERE table_schema = '${sch}';`;
    }
    if (kind === 'columns') {
      return `SELECT column_name FROM information_schema.columns WHERE table_schema = '${sch}' AND table_name = '${table}';`;
    }
    return `SELECT indexname FROM pg_indexes WHERE schemaname = '${sch}' AND tablename = '${table}';`;
  },
  listDatabasesLogText:
    'SELECT datname FROM pg_database WHERE datistemplate = false AND datallowconn = true ORDER BY datname;'
};
