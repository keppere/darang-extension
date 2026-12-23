// ──────────────────────────────────────────────
// completion.ts — SQLite autocomplete strategy. SQLite has no ENUM type (values are
// enforced, if at all, by CHECK constraints), so there are no enum values to resolve.
// ──────────────────────────────────────────────

import {
  noEnumValues,
  noopPrewarm,
  type CompletionDialectStrategy
} from '@host/renderer/sqlCompletion';

export const sqliteCompletionStrategy: CompletionDialectStrategy = {
  dialect: 'sqlite',
  resolveEnumValues: noEnumValues,
  prewarmCaches: noopPrewarm
};
