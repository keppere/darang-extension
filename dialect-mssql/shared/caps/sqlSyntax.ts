import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteBracketed } from '@host/shared/dialects/sqlSyntax';

function stripCliMetaCommands(sql: string): string {
  return sql.replace(/^([ \t]*)(:(?:setvar|r|connect|on\s+error|out)\b|!!)/gim, '$1-- $2');
}

function preprocessLine(line: string): string {
  const leadingWs = line.length - line.trimStart().length;
  const rest = line.slice(leadingWs);
  return /^(:(?:setvar|r|connect|on\s+error|out)\b|!!)/i.test(rest)
    ? line.slice(0, leadingWs) + '-- ' + rest
    : line;
}

// The Darang dump wraps database DDL in `IF <edition/exists guard> … BEGIN … END` so it is skipped
// on Azure SQL Database: look through the wrapper to the statement it guards.
function unguardDatabaseDdl(statement: string): string {
  if (!/^if\b/i.test(statement)) return statement;
  const m = statement.match(/\b(?:create|drop)\s+database\b[\s\S]*$/i);
  return m ? m[0] : statement;
}

function timeGroupExpr(column: string, seconds: number): string {
  return `DATEADD(SECOND, CAST(DATEDIFF_BIG(SECOND, '1970-01-01', ${column}) / ${seconds} * ${seconds} % 86400 AS int), DATEADD(DAY, CAST(DATEDIFF_BIG(SECOND, '1970-01-01', ${column}) / ${seconds} * ${seconds} / 86400 AS int), CAST('1970-01-01' AS datetime2)))`;
}

export const mssqlSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  blockCommentsNest: true,
  extraIdentifierQuotePairs: [{ open: '[', close: ']' }],
  parameterStyle: 'at-numbered',
  editConflictCheck: { tableHint: ' WITH (UPDLOCK)' },
  supportsSqlFileExecution: true,
  batchSeparator: 'go',
  cursorStatementScanner: 'tsql',
  formatterLanguage: 'tsql',
  stripCliMetaCommands,
  preprocessLine,
  parseConnectMetaCommand: () => null,
  supportsUseDatabase: true,
  unguardDatabaseDdl,
  rowLimitStyle: 'top-offset-fetch',
  addForeignKeySyntax: 'alter-with-check-add',
  variableSigil: '@',
  completionTriggerCharacters: ['[', '@'],
  valueEscape: {
    binaryLiteral: hex => `0x${hex}`,
    booleanLiteral: value => (value ? '1' : '0'),
    unicodeStringPrefix: 'N'
  },
  timeGroupExpr,
  quoteIdentifier: quoteBracketed,
  // SHOWPLAN has to be alone in its batch, which one execute call cannot express.
  buildExplainStatement: () => null
};
