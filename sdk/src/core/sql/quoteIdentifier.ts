import type { DialectId } from '@shared/types/connection.types';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';
import { FALLBACK_DIALECT } from '@shared/utils/fallbackDialect';

/** Wraps an identifier (database, table, or column name) in the quote characters of the given dialect. */
export function quoteIdentifier(name: string, dialect: DialectId = FALLBACK_DIALECT): string {
  return getSqlSyntaxCapabilities(dialect).quoteIdentifier(name);
}
