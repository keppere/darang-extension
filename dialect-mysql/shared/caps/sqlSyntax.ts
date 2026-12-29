import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteBackticked, wrapExplain } from '@host/shared/dialects/sqlSyntax';

declare module '@host/shared/dialects/sqlSyntax' {
  interface ExtensionFormatterLanguages {
    mysql: true;
  }
}

function stripCliMetaCommands(sql: string): string {
  return sql
    .replace(/^[ \t]*(delimiter)\b/gim, (match, p1) => match.replace(p1, '--limiter'))
    .replace(/^[ \t]*(source)\b/gim, (match, p1) => match.replace(p1, '--ource'))
    .replace(/^[ \t]*(\\!)/gm, '--!');
}

function timeGroupExpr(column: string, seconds: number): string {
  return `FROM_UNIXTIME(UNIX_TIMESTAMP(${column}) DIV ${seconds} * ${seconds})`;
}

function preprocessLine(line: string): string {
  const leadingWs = line.length - line.trimStart().length;
  const rest = line.slice(leadingWs);
  return /^(source\b|\\[!.q])/i.test(rest) ? line.slice(0, leadingWs) + '-- ' + rest : line;
}

export const mysqlSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  textIsOrderable: true,
  extraLineCommentPrefixes: ['#'],
  extraIdentifierQuotePairs: [{ open: '`', close: '`' }],
  editConflictCheck: { lockClause: ' FOR UPDATE' },
  supportsSqlFileExecution: true,
  supportsDelimiterDirective: true,
  compoundBlockKeywords: ['if', 'while', 'loop', 'repeat', 'case'],
  compoundStatementStarter:
    /^\s*(create\s+(or\s+replace\s+)?(definer\s*=\s*(?:(?:'[^']*'|"[^"]*"|`[^`]*`|[^\s@]+)(?:\s*@\s*(?:'[^']*'|"[^"]*"|`[^`]*`|[^\s@]+))?)\s+)?(procedure|(?:aggregate\s+)?function|event|trigger)|delimiter)\b/i,
  formatterLanguage: 'mysql',
  stripCliMetaCommands,
  preprocessLine,
  parseConnectMetaCommand: () => null,
  supportsUseDatabase: true,
  schemaIsDatabaseSynonym: true,
  unguardDatabaseDdl: statement => statement,
  supportsRowValueComparison: true,
  addForeignKeySyntax: 'alter-add',
  executableComments: true,
  explainAnalyzeRunsDml: false,
  bitIsInteger: true,
  valueEscape: {
    backslashEscapes: true,
    binaryLiteral: hex => `X'${hex}'`,
    booleanLiteral: value => (value ? 'TRUE' : 'FALSE')
  },
  timeGroupExpr,
  quoteIdentifier: quoteBackticked,
  buildExplainStatement: sql => wrapExplain(sql, 'EXPLAIN FORMAT=JSON')
};
