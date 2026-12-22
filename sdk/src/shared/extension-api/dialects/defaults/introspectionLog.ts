import type { IntrospectionLogCapabilities } from '../introspectionLog';

export const defaultIntrospectionLog: IntrospectionLogCapabilities = {
  introspectionLogSql(kind, { schema, table }) {
    const schemaFilter = schema ? `table_schema = '${schema}'` : '1 = 1';
    if (kind === 'tables') {
      return `SELECT table_name FROM information_schema.tables WHERE ${schemaFilter};`;
    }
    if (kind === 'columns') {
      return `SELECT column_name FROM information_schema.columns WHERE ${schemaFilter} AND table_name = '${table}';`;
    }
    return `-- indexes for ${table ?? ''}`;
  }
};
