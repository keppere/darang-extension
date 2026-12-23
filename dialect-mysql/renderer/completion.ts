// ──────────────────────────────────────────────
// completion.ts — MySQL/MariaDB autocomplete strategy. Enum values are inline in the
// column type (`enum('a','b','c')` from information_schema.COLUMN_TYPE), so no cache warming
// is needed.
// ──────────────────────────────────────────────

import {
  noopPrewarm,
  parseEnumValues,
  type CompletionDialectStrategy
} from '@host/renderer/sqlCompletion';

export const mysqlCompletionStrategy: CompletionDialectStrategy = {
  dialect: 'mysql',
  resolveEnumValues: col => parseEnumValues(col.type),
  prewarmCaches: noopPrewarm
};
