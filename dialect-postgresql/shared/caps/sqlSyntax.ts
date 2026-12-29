import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted, wrapExplain } from '@host/shared/dialects/sqlSyntax';
import { parsePsqlConnect } from '../psqlConnect';

declare module '@host/shared/dialects/sqlSyntax' {
  interface ExtensionFormatterLanguages {
    postgresql: true;
  }
}

function stripCliMetaCommands(sql: string): string {
  return sql.replace(/^[ \t]*(\\(?:connect|c|i|q|d[a-z]*|echo|set|copy))\b/gim, (_match, p1) => {
    return '--' + p1.slice(2);
  });
}

function timeGroupExpr(column: string, seconds: number): string {
  return `to_timestamp(floor(extract(epoch from ${column}) / ${seconds}) * ${seconds})`;
}

// Any psql backslash command (connect, c, i, dot, restrict, pset…) is never SQL.
function preprocessLine(line: string): string {
  const leadingWs = line.length - line.trimStart().length;
  const rest = line.slice(leadingWs);
  return rest.startsWith('\\') ? line.slice(0, leadingWs) + '--' + rest.slice(1) : line;
}

export const postgresSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  textIsOrderable: true,
  blockCommentsNest: true,
  supportsDollarQuoting: true,
  supportsEscapeStrings: true,
  parameterStyle: 'numbered',
  editConflictCheck: { lockClause: ' FOR UPDATE' },
  parameterForms: ['dollar-numbered', 'colon-named'],
  arraySubscripts: true,
  // Only `BEGIN ATOMIC` puts statements outside a quoted body.
  compoundBlockKeywords: ['case'],
  compoundStatementStarter: /^\s*create\s+(or\s+replace\s+)?(function|procedure)\b/i,
  supportsSqlFileExecution: true,
  formatterLanguage: 'postgresql',
  stripCliMetaCommands,
  preprocessLine,
  parseConnectMetaCommand: parsePsqlConnect,
  unguardDatabaseDdl: statement => statement,
  supportsRowValueComparison: true,
  addForeignKeySyntax: 'alter-add',
  valueEscape: {
    binaryLiteral: hex => `E'\\\\x${hex}'`,
    booleanLiteral: value => (value ? 'TRUE' : 'FALSE')
  },
  timeGroupExpr,
  quoteIdentifier: quoteDoubleQuoted,
  buildExplainStatement: sql => wrapExplain(sql, 'EXPLAIN (FORMAT JSON)')
};
