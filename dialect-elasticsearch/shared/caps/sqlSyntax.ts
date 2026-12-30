import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted, wrapExplain } from '@host/shared/dialects/sqlSyntax';

// SqlSyntaxCapabilities is modeled on Elasticsearch SQL's real grammar (this only governs
// SQL-mode text, not DSL/JSON — DSL mode bypasses this registry entirely):
// - No dollar-quoting, no DELIMITER directive, no compound statements
// - Positional parameter placeholders (?)
// - Double-quoted identifiers
// - Formatter language: ANSI 'sql' mode supported by sql-formatter
// - buildExplainStatement: returns null (ES SQL _sql endpoint has no EXPLAIN)
export const elasticsearchSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  queryModeParameterForms: { esql: ['question', 'question-numbered', 'question-named'] },
  stripCliMetaCommands: sql => sql,
  preprocessLine: line => line,
  parseConnectMetaCommand: () => null,
  supportsUseDatabase: true,
  unguardDatabaseDdl: statement => statement,
  valueEscape: {
    binaryLiteral: hex => `X'${hex}'`,
    booleanLiteral: value => (value ? 'TRUE' : 'FALSE')
  },
  timeGroupExpr: (column, seconds) => `HISTOGRAM(${column}, INTERVAL ${seconds} SECOND)`,
  // Its grammar has no OFFSET.
  rowLimitStyle: 'limit',
  quoteIdentifier: quoteDoubleQuoted,
  buildExplainStatement: sql => wrapExplain(sql, 'EXPLAIN')
};
