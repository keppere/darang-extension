/** The schema reads the bridge logs to the terminal. */
export type IntrospectionKind = 'tables' | 'columns' | 'indexes';

export interface IntrospectionParts {
  database: string;
  schema?: string;
  table?: string;
}

/**
 * The SQL text shown in the terminal status log for a schema-introspection read. It only affects
 * the log line (the real query runs adapter-side), but showing the `SHOW …` form for every
 * dialect was misleading: file engines read `sqlite_master` / PRAGMAs, other engines `information_schema`.
 */
export interface IntrospectionLogCapabilities {
  introspectionLogSql: (kind: IntrospectionKind, parts: IntrospectionParts) => string;
  /** The log text of listing the databases. Without it, a comment: the adapter asks no server for them. */
  listDatabasesLogText?: string;
  /** The log text of dropping a database. Without it, `DROP DATABASE …;`. */
  dropDatabaseLogText?: (database: string) => string;
}

const q = (name?: string) => (name ? `\`${name}\`` : '');

/** The `SHOW …` form. Also the default for a dialect without its own catalogue queries. */
export const SHOW_STATEMENT_INTROSPECTION_LOG: IntrospectionLogCapabilities = {
  introspectionLogSql(kind, { database, schema, table }) {
    if (kind === 'tables') {
      return schema
        ? `SHOW TABLES IN ${q(database)}.${q(schema)};`
        : `SHOW TABLES IN ${q(database)};`;
    }
    const target = schema
      ? `${q(database)}.${q(schema)}.${q(table)}`
      : `${q(database)}.${q(table)}`;
    return kind === 'columns' ? `SHOW COLUMNS FROM ${target};` : `SHOW INDEX FROM ${target};`;
  }
};
