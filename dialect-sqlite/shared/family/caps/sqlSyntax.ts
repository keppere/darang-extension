import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted, wrapExplain } from '@host/shared/dialects/sqlSyntax';

function timeGroupExpr(column: string, seconds: number): string {
  return `datetime((strftime('%s', ${column}) / ${seconds}) * ${seconds}, 'unixepoch')`;
}

export const sqliteFamilySqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  textIsOrderable: true,
  extraIdentifierQuotePairs: [{ open: '[', close: ']' }],
  parameterStyle: 'named-or-numbered',
  editConflictCheck: {},
  parameterForms: ['question', 'question-numbered', 'colon-named', 'dollar-named', 'at-named'],
  supportsSqlFileExecution: true,
  // SQLite triggers have no IF/WHILE/LOOP control-flow keywords, but a `CASE ... END`
  // expression is legal inside one (e.g. `SET x = CASE WHEN ... END`). Without tracking
  // 'case' as its own nesting level the way some dialects do, that expression's bare `END` would
  // decrement the outer trigger's BEGIN depth to zero, causing the statement splitter to treat
  // the following semicolon as a top-level boundary instead of the trigger's own.
  compoundBlockKeywords: ['case'],
  compoundStatementStarter: /^\s*create\s+trigger\b/i,
  formatterLanguage: 'sqlite',
  stripCliMetaCommands: sql => sql,
  preprocessLine: line => line,
  parseConnectMetaCommand: () => null,
  unguardDatabaseDdl: statement => statement,
  alwaysAppendsDelimiter: true,
  supportsRowValueComparison: true,
  valueEscape: {
    // SQLite's native BLOB literal — same syntax as X'..' hex literals, unlike Postgres's E'\x..' bytea
    // escape. The pre-registry code only special-cased one dialect here and sent every other
    // dialect (including sqlite/d1) through the Postgres branch, so a BLOB column exported from
    // a SQLite/D1 connection got invalid `E'\x..'` syntax it doesn't understand.
    binaryLiteral: hex => `X'${hex}'`,
    booleanLiteral: value => (value ? 'TRUE' : 'FALSE')
  },
  timeGroupExpr,
  quoteIdentifier: quoteDoubleQuoted,
  buildExplainStatement: sql => wrapExplain(sql, 'EXPLAIN QUERY PLAN')
};
