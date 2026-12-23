import type { DialectId } from '@shared/types/connection.types';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';

export function commentOutCliCommands(sql: string, dialect: DialectId): string {
  return getSqlSyntaxCapabilities(dialect).stripCliMetaCommands(sql);
}
