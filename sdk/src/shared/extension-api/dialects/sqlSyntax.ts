import type { QueryMode } from './queryExecution';

/** Identifier quoting styles. Each dialect file picks one for its `quoteIdentifier` field. */
export const quoteDoubleQuoted = (name: string): string => `"${name.replace(/"/g, '""')}"`;
export const quoteBracketed = (name: string): string => `[${name.replace(/]/g, ']]')}]`;
export const quoteBackticked = (name: string): string => `\`${name.replace(/`/g, '``')}\``;

/**
 * Wraps a statement in an EXPLAIN prefix. A trailing semicolon is dropped because it would land in
 * the middle of the wrapped statement. Returns null for an empty statement.
 */
export function wrapExplain(sql: string, prefix: string): string | null {
  const stmt = sql.trim().replace(/;\s*$/, '');
  if (!stmt) return null;
  return `${prefix} ${stmt}`;
}

/**
 * A placeholder form a person may type in a query. The editor turns every form into the driver's
 * own bind syntax (`?`, `$n`, `@__pN`) before running — see `parameterStyle` for that half.
 */
export type ParameterForm =
  | 'question' // ?
  | 'question-numbered' // ?1
  | 'question-named' // ?name (ES|QL)
  | 'colon-named' // :name
  | 'dollar-numbered' // $1
  | 'dollar-named' // $name (and $1: both read as names)
  | 'at-named'; // @name

/**
 * Per-dialect description of token-level SQL syntax — comment styles, quoting, parameter
 * placeholders, compound-block handling, and value serialization. Replaces scattered
 * `dialect === 'x'` checks in tokenizer.ts, statementSplitter.ts, cliHelpers.ts, formatter.ts,
 * sqlSerializer.ts, sqlExporter.ts, exportUtils.ts, and chart macros with one object each reads.
 *
 * This is distinct from `SchemaCapabilities` (container/object topology) and
 * `TableEditorCapabilities` (column-type catalog) — it's about the syntax of SQL text itself,
 * not what database objects exist.
 */
export interface SqlSyntaxCapabilities {
  /** Line-comment prefixes this dialect recognizes, beyond the universal `--` (e.g. `#`). */
  extraLineCommentPrefixes: string[];
  /** Whether block comments can nest inside one another (a nested opener needs its own closer). */
  blockCommentsNest: boolean;
  /** Whether `$$...$$` / `$tag$...$tag$` dollar-quoted string literals are recognized
   *  (used for function/trigger bodies instead of escaped single quotes). */
  supportsDollarQuoting: boolean;
  /** Whether `E'...'` / `e'...'` escape string literals with backslash escapes are recognized
   *  (escape-string engines). */
  supportsEscapeStrings: boolean;
  /** Additional quoted-identifier delimiter pairs this dialect's tokenizer should recognize,
   *  beyond the universal `"..."` — e.g. backtick quoting, or file-engine/T-SQL's bracket (file engines'
   *  parser accepts multiple quoting styles for cross-dialect compatibility even though its own
   *  generated SQL always uses double quotes — see `quoteIdentifier`). Empty when nothing beyond
   *  the universal double-quote is recognized. */
  extraIdentifierQuotePairs: { open: string; close: string }[];
  /** How bind-parameter placeholders are written: `?` positional (the default),
   *  `$1` numbered, mixed `:name`/`$name`/`?1`/`@name` forms alongside
   *  plain `?`, or T-SQL's `@__p1` numbered binds. */
  parameterStyle: 'positional' | 'numbered' | 'named-or-numbered' | 'at-numbered';
  /** Before a save writes, the edited rows are read again and the save is refused when someone else changed them. `tableHint`
   *  follows the table and `lockClause` the statement, to lock the rows until the save ends. Null: rows are not checked. */
  editConflictCheck: { tableHint?: string; lockClause?: string } | null;
  /** Whether a multi-statement `.sql` script can be streamed through "Run SQL File" (`query:execute-file`).
   *  False for an engine that speaks REST/DSL. */
  supportsSqlFileExecution: boolean;
  /** Client-side batch separator that delimits batches in multi-batch scripts (T-SQL's GO).
   *  Null for every dialect that uses standard statement delimiters (;). */
  batchSeparator: 'go' | null;
  /** How the caret picks the unit a plain Run executes when nothing is selected: `generic` splits on `;` over the
   *  whole text (every dialect but one); `tsql` first takes the `GO` batch under the caret, then the statement inside it
   *  (T-SQL has optional semicolons, `BEGIN … END` blocks and procedure bodies that run to the end of the batch). */
  cursorStatementScanner: 'generic' | 'tsql';
  /** Placeholder forms a person may type in this dialect's SQL mode. `@@name` is never a parameter.
   *  `?` is absent where `?`, `?|`, `?&` are jsonb / hstore / geometric operators and
   *  binds are `$1` (issue #104 P1); `@name` is absent where `@` is a user variable or T-SQL local
   *  variable, so client binds use `?` or `:name`, issue #90 M1). `:name` is Darang's cross-dialect
   *  named-parameter sugar. This is what a person types; `parameterStyle` is how a bind is written to
   *  the driver. */
  parameterForms: ParameterForm[];
  /** Forms for a query mode whose grammar differs from the dialect's SQL.
   *  Absent = the mode uses `parameterForms`. */
  queryModeParameterForms?: Partial<Record<QueryMode, ParameterForm[]>>;
  /** Whether `[…]` is an array subscript, so a `:` inside it is a slice and never a parameter
   *  (false where brackets quote identifiers: file engines, T-SQL). */
  arraySubscripts: boolean;
  /** Whether `DELIMITER` directives are supported in multi-statement scripts. */
  supportsDelimiterDirective: boolean;
  /** Keywords that open a nested compound block inside a stored routine (such as
   *  IF/WHILE/LOOP/REPEAT/CASE, each needing its own END) — null when this dialect has no such
   *  nested-block concept in the statement splitter (file-engine triggers only nest BEGIN/END). */
  compoundBlockKeywords: string[] | null;
  /** Matches the start of a statement whose body will contain BEGIN/END pairs the statement
   *  splitter must not split on (e.g. CREATE PROCEDURE/FUNCTION/EVENT/TRIGGER/DELIMITER,
   *  CREATE TRIGGER). Null when this dialect has no compound-body statements. */
  compoundStatementStarter: RegExp | null;
  /** Language bucket passed to the third-party SQL formatting/minifying library. */
  formatterLanguage: FormatterLanguage;
  /** Comments-out this dialect's CLI meta-commands (e.g. DELIMITER/SOURCE/backslash-!,
   *  psql's backslash-connect/backslash-d/backslash-echo/etc.) so they don't get sent to the
   *  server as SQL. Identity function for dialects with no CLI meta-command syntax. */
  stripCliMetaCommands(sql: string): string;
  /** Comments out a CLI meta-command line the streaming file runner must never send as SQL (psql
   *  backslash commands, `source` / backslash-bang-dot-q, sqlcmd `:r` / `:setvar` / `!!`), keeping the
   *  line's indentation. Identity for dialects with no meta-commands. Not `stripCliMetaCommands`, which
   *  rewrites a whole script and leaves different lines alone. */
  preprocessLine(line: string): string;
  /** Reads a psql `\c db` / `\connect db` meta-command: the target database name, or null when the line is
   *  not one or the dialect has no such command. */
  parseConnectMetaCommand(line: string): string | null;
  /** Whether a bare `USE <db>` statement switches the database (false where `USE` could only be an
   *  identifier, e.g. file engines). True for a search engine and catalog-capable file engines only so
   *  the file runner keeps the path it has always taken; their `USE` is simply not special-cased. */
  supportsUseDatabase: boolean;
  /** Whether `CREATE|DROP SCHEMA` is an exact synonym of `CREATE|DROP DATABASE`. On
   *  catalog+schema engines `CREATE SCHEMA` makes a namespace inside the current database. */
  schemaIsDatabaseSynonym: boolean;
  /** Looks through a wrapper that guards database DDL (the T-SQL dump's `IF <guard> BEGIN … END`) and returns
   *  the `CREATE|DROP DATABASE` statement it holds, or the input unchanged. Identity for other dialects. */
  unguardDatabaseDdl(statement: string): string;
  /** True when the streaming file runner always puts the delimiter back on a finished statement (file engines and
   *  hosted file engines need it for trigger bodies). Other dialects get it back only on a compound statement. */
  alwaysAppendsDelimiter: boolean;
  /** How a row-limited SELECT is written: `LIMIT n OFFSET m`, or T-SQL's `SELECT TOP (n)` /
   *  `ORDER BY … OFFSET m ROWS FETCH NEXT n ROWS ONLY`. */
  rowLimitStyle: 'limit-offset' | 'limit' | 'top-offset-fetch';
  /** Whether `(a, b) > (?, ?)` row-value comparison is valid (false on T-SQL, where a keyset predicate is
   *  expanded into `a > x OR (a = x AND b > y)`). */
  supportsRowValueComparison: boolean;
  /** How `ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY` is written: plain (`alter-add`), with T-SQL's `WITH
   *  CHECK` (`alter-with-check-add`), or not at all (`unsupported`: file engines declare keys in CREATE
   *  TABLE; engines without post-create FK alterations use `unsupported`). */
  addForeignKeySyntax: 'alter-add' | 'alter-with-check-add' | 'unsupported';
  /** Whether `/*! … *\/` (and `/*M! … *\/`) comments run as SQL on servers with executable comments. */
  executableComments: boolean;
  /** Whether `EXPLAIN ANALYZE UPDATE|DELETE|INSERT` actually executes the DML statement.
   *  True by default, the strict choice; false where the server measures the read of such a statement and
   *  changes nothing (a leading `ANALYZE UPDATE` still runs). */
  explainAnalyzeRunsDml: boolean;
  /** Whether a column of type TEXT can stand in ORDER BY (SQL Server refuses its own). */
  textIsOrderable: boolean;
  /** Whether a BIT column reads as an integer rather than a bit string. */
  bitIsInteger: boolean;
  /** The sigil of a local variable (`@x` in T-SQL), or null when the dialect has none the editor completes. */
  variableSigil: '@' | null;
  /** Characters beyond the common set that open the completion list (T-SQL: `[` and `@`). */
  completionTriggerCharacters: string[];
  valueEscape: {
    /** Whether a backslash in a string/JSON value must itself be escaped before the value is
     *  single-quoted (for engines with backslash escapes, outside NO_BACKSLASH_ESCAPES mode). */
    backslashEscapes: boolean;
    /** Formats a hex-encoded buffer/blob value as this dialect's binary literal
     *  (`X'..'` for file engines and hex-literal engines, `E'\\x..'` for Postgres, `0x..` for T-SQL). */
    binaryLiteral(hex: string): string;
    /** Formats a JS boolean as this dialect's literal (`TRUE` / `FALSE`, or `1` / `0` on T-SQL). */
    booleanLiteral(value: boolean): string;
    /** Prefix of a Unicode string literal: `N` on T-SQL (`N'text'`), empty elsewhere. */
    unicodeStringPrefix: 'N' | '';
  };
  /** Expands the widget `$__timeGroup(column, interval)` macro into this dialect's
   *  time-bucketing SQL expression. */
  timeGroupExpr(column: string, seconds: number): string;
  /**
   * A widget's time range for a language without SQL's dates: `$__timeFrom()` and `$__timeTo()` as `literal`,
   * `$__timeFilter(column)` as `range`. Absent: a quoted local time and `BETWEEN`.
   */
  timeMacros?: {
    literal(date: Date): string;
    range(column: string, from: Date, to: Date): string;
  };
  /** Statement starters that can be evaluated as pure read queries in this dialect beyond SELECT and WITH
   *  (e.g. FROM-first, PIVOT, SUMMARIZE, DESCRIBE, SHOW, EXPLAIN). */
  readOnlyStarters?: string[];
  /** Wraps an identifier in this dialect's quote style (double quotes, T-SQL brackets, backticks). */
  quoteIdentifier(name: string): string;
  /** Wraps a statement in this dialect's EXPLAIN syntax, or null if the dialect cannot explain a
   *  statement in one call. The engines disagree on more than spelling: some engines emit a JSON
   *  plan, file engines only the row-per-step `EXPLAIN QUERY PLAN`, and SQL Server has no EXPLAIN (its plan comes
   *  from a SET option that must be alone in its batch). */
  buildExplainStatement(sql: string): string | null;
  /** Set only by engines whose `SELECT` can read the machine's files or the network. The
   *  read-only guard refuses these functions and file-path table references, because a read-only
   *  transaction does not stop them. Absent means a SELECT cannot reach outside the database. */
  fileAccess?: FileAccessRules;
}

/**
 * Extension formatter language identifiers, registered by dialect packs via
 * `declare module '@host/shared/dialects/sqlSyntax'`.
 */
export interface ExtensionFormatterLanguages {}

export type FormatterLanguage = 'sql' | 'tsql' | keyof ExtensionFormatterLanguages;

export interface FileAccessRules {
  /** Table and scalar functions refused by exact lowercase name. */
  functions: readonly string[];
  /** Function-name prefixes refused (`read_` covers `read_csv`, `read_parquet`, `read_xlsx`…). */
  functionPrefixes: readonly string[];
  /** Function-name suffixes refused (`_scan` covers `parquet_scan`, `iceberg_scan`…). */
  functionSuffixes: readonly string[];
  /** Whether `FROM 'x'` is a replacement scan that opens the file named by the string. */
  stringLiteralTable: boolean;
}

// A database name: `"…"` (with `""` escape), `` `…` `` (with ``` `` ``` escape), `[…]` (with `]]` escape),
// or a bare run up to the next whitespace / quote / `;` / `(`.
export const DB_NAME = String.raw`"((?:[^"]|"")+)"|\`((?:[^\`]|\`\`)+)\`|\[((?:[^\]]|\]\])+)\]|([^\s"\[\`\`;()]+)`;

export function pickDbName(m: RegExpMatchArray | null): string | null {
  if (!m) return null;
  if (m[1] != null) return m[1].replace(/""/g, '"');
  if (m[2] != null) return m[2].replace(/``/g, '`');
  if (m[3] != null) return m[3].replace(/\]\]/g, ']');
  return m[4] ?? null;
}
