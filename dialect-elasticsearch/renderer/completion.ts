// ──────────────────────────────────────────────
// completion.ts — Elasticsearch autocomplete strategy. Elasticsearch has
// no ENUM type, so there are no enum values to resolve.
// ──────────────────────────────────────────────

import {
  noEnumValues,
  noopPrewarm,
  type CompletionDialectStrategy
} from '@host/renderer/sqlCompletion';

export const elasticsearchCompletionStrategy: CompletionDialectStrategy = {
  dialect: 'elasticsearch',
  resolveEnumValues: noEnumValues,
  prewarmCaches: noopPrewarm
};
