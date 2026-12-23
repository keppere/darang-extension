// ──────────────────────────────────────────────
// completion.ts — Cloudflare D1 autocomplete strategy. D1 is SQLite under the hood, so
// like SQLite it has no ENUM type and no enum values to resolve.
// ──────────────────────────────────────────────

import {
  noEnumValues,
  noopPrewarm,
  type CompletionDialectStrategy
} from '@host/renderer/sqlCompletion';

export const d1CompletionStrategy: CompletionDialectStrategy = {
  dialect: 'd1',
  resolveEnumValues: noEnumValues,
  prewarmCaches: noopPrewarm
};
