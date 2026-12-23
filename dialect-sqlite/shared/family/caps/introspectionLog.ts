import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

/** SQLite and Cloudflare D1 both read `sqlite_master` and PRAGMAs. */
export const sqliteFamilyIntrospectionLog: CapsInput<'introspectionLog'> = {
  introspectionLogSql(kind, { table }) {
    if (kind === 'tables') {
      return `SELECT name, type FROM sqlite_master WHERE type IN ('table','view');`;
    }
    if (kind === 'columns') return `PRAGMA table_xinfo("${table}");`;
    return `PRAGMA index_list("${table}");`;
  }
};
