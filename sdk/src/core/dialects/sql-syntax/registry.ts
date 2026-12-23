import type { DialectId } from '@shared/types/connection.types';
import type { SqlSyntaxCapabilities } from './types';
import { dialectCaps } from '@host/shared/dialects/registry';

export function getSqlSyntaxCapabilities(dialect: DialectId): SqlSyntaxCapabilities {
  return dialectCaps(dialect, 'sqlSyntax');
}
