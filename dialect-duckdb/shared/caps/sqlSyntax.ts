import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted, wrapExplain } from '@host/shared/dialects/sqlSyntax';

declare module '@host/shared/dialects/sqlSyntax' {
  interface ExtensionFormatterLanguages {
    duckdb: true;
  }
}

// The DuckDB shell's dot-commands (`.open`, `.tables`, `.mode`) are not SQL.
function stripCliMetaCommands(sql: string): string {
  return sql.replace(/^[ \t]*(\.[a-z_]+)\b/gim, (_match, p1) => '--' + p1.slice(1));
}

// `time_bucket` takes an INTERVAL width and returns the bucket's start in the column's own type.
function timeGroupExpr(column: string, seconds: number): string {
  return `time_bucket(INTERVAL '${seconds} seconds', ${column})`;
}

// Every fact below was checked against DuckDB 2.0.0: block comments nest, `$$…$$` and `$tag$…$tag$` strings work, `E'…'` strings work,
// and `list[1:3]` is a slice (so a `:` inside `[…]` is never a bind).
export const duckdbSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  textIsOrderable: true,
  blockCommentsNest: true,
  supportsDollarQuoting: true,
  supportsEscapeStrings: true,
  // Darang rewrites what a person types into positional `?` binds before they reach the driver.
  // `?` and `$1` bind positionally and `$name` by name in DuckDB; `:name` is Darang's cross-dialect sugar.
  // `@name` is left out (a macro parameter is a bare name, and `@` is not a DuckDB variable sigil).
  parameterForms: ['question', 'dollar-numbered', 'dollar-named', 'colon-named'],
  arraySubscripts: true,
  // The engine itself refuses a save that meets a change made at the same moment.
  editConflictCheck: {},
  supportsSqlFileExecution: true,
  // No triggers, procedures or events: a macro body is one expression and carries no `;`.
  formatterLanguage: 'duckdb',
  stripCliMetaCommands,
  preprocessLine: line => line,
  parseConnectMetaCommand: () => null,
  supportsUseDatabase: true,
  unguardDatabaseDdl: statement => statement,
  supportsRowValueComparison: true,
  valueEscape: {
    // `'\xDE\xAD'::BLOB`: a BLOB literal is a string of `\xHH` escapes cast to BLOB.
    binaryLiteral: hex => `'${(hex.match(/../g) ?? []).map(h => `\\x${h}`).join('')}'::BLOB`,
    booleanLiteral: value => (value ? 'TRUE' : 'FALSE')
  },
  timeGroupExpr,
  readOnlyStarters: [
    'select',
    'with',
    'show',
    'explain',
    'describe',
    'desc',
    'values',
    'from',
    'pivot',
    'unpivot',
    'summarize'
  ],
  quoteIdentifier: quoteDoubleQuoted,
  buildExplainStatement: sql => wrapExplain(sql, 'EXPLAIN'),
  // A READ ONLY transaction blocks database writes only. Readers open any file or URL the process can
  // reach, `query()` runs a string as SQL, and the secrets functions list stored credentials.
  fileAccess: {
    functions: [
      'glob',
      'sniff_csv',
      'query',
      'query_table',
      'duckdb_secrets',
      'which_secret',
      'duckdb_secret_functions',
      'duckdb_settings',
      'current_setting',
      'pragma_database_list',
      'duckdb_extensions',
      'getenv',
      'parquet_metadata',
      'parquet_schema',
      'parquet_file_metadata',
      'parquet_kv_metadata',
      'parquet_bloom_probe',
      'st_read',
      'st_readosm'
    ],
    functionPrefixes: ['read_'],
    functionSuffixes: ['_scan'],
    stringLiteralTable: true
  }
};
