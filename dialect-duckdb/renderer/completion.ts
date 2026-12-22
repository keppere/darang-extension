// ──────────────────────────────────────────────
// completion.ts — DuckDB autocomplete strategy. A user-defined ENUM is a named type whose labels live in
// `duckdb_types()`; resolving them is not built yet, so for now there are no enum values to offer.
// ──────────────────────────────────────────────

import {
  noEnumValues,
  noopPrewarm,
  type CompletionDialectStrategy
} from '@host/renderer/sqlCompletion';

export const duckdbCompletionStrategy: CompletionDialectStrategy = {
  dialect: 'duckdb',
  resolveEnumValues: noEnumValues,
  prewarmCaches: noopPrewarm
};
