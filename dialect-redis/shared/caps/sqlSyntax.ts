import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';

// Redis speaks RESP commands rather than SQL; SQL-file execution and EXPLAIN are off.
export const redisSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  extraLineCommentPrefixes: ['#'],
  parameterForms: [],
  stripCliMetaCommands: text => text,
  preprocessLine: line => line,
  parseConnectMetaCommand: () => null,
  unguardDatabaseDdl: stmt => stmt,
  valueEscape: {
    binaryLiteral: hex => `X'${hex}'`,
    booleanLiteral: value => (value ? 'TRUE' : 'FALSE')
  },
  timeGroupExpr: column => column,
  quoteIdentifier: quoteDoubleQuoted,
  buildExplainStatement: () => null
};
