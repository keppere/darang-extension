import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';

// MongoDB has no SQL: running SQL files and EXPLAIN stay off.
export const mongoSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  parameterForms: [],
  quoteIdentifier: quoteDoubleQuoted
};
