// ──────────────────────────────────────────────
// completion.ts — SQL Server autocomplete strategy. SQL Server has no ENUM type
// (the equivalent is a CHECK constraint or a lookup table), so there are no enum values to
// resolve.
// ──────────────────────────────────────────────

import {
  noEnumValues,
  noopPrewarm,
  type CompletionDialectStrategy
} from '@host/renderer/sqlCompletion';

export const mssqlCompletionStrategy: CompletionDialectStrategy = {
  dialect: 'mssql',
  resolveEnumValues: noEnumValues,
  prewarmCaches: noopPrewarm
};
