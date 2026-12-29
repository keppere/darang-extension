import type { DialectId } from '@shared/types/connection.types';
import {
  formatDateForSql,
  RAW_SQL_MARKER,
  type SqlValueStrategy
} from '@host/shared/dialects/sqlValue';
import { dialectRules } from '@host/shared/dialects/registry';

export { formatDateForSql, RAW_SQL_MARKER, type SqlValueStrategy };

/** The dialect's value strategy, from its pack (`DialectCore.sqlValue`); the ANSI one when it is not installed. */
export function sqlValueStrategy(dialect: DialectId): SqlValueStrategy {
  return dialectRules(dialect).sqlValue;
}
