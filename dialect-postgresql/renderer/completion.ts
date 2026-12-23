// ──────────────────────────────────────────────
// completion.ts — PostgreSQL autocomplete strategy. A column's type is the name
// of a user-defined enum type (`mood`, `catalog.mood`, `mood[]`); the actual labels live in
// a separate `CREATE TYPE ... AS ENUM` definition, cached in the schema store's enumTypes
// map and warmed via `prewarmCaches` before a lookup.
// ──────────────────────────────────────────────

import {
  getCachedEnumTypes,
  loadEnumTypes,
  parseEnumValues,
  type CompletionDialectStrategy,
  type DialectRuntimeContext,
  type SchemaEntry
} from '@host/renderer/sqlCompletion';

function bareTypeName(colType: string): string {
  // `"catalog"."mood"` / `catalog.mood` / `mood[]` -> `mood`
  return (colType.split('.').pop() ?? '')
    .replace(/\[\]$/, '')
    .replace(/^["'`]|["'`]$/g, '')
    .trim();
}

export const postgresCompletionStrategy: CompletionDialectStrategy = {
  dialect: 'postgresql',

  resolveEnumValues(col, ctx: DialectRuntimeContext) {
    const inline = parseEnumValues(col.type);
    if (inline) return inline;

    const typeName = bareTypeName(col.type);
    if (!typeName) return null;

    const enumTypes = getCachedEnumTypes(ctx.connectionId, ctx.dbName, ctx.activeSchema);
    const match = enumTypes?.find(t => t.name.toLowerCase() === typeName.toLowerCase());
    return match ? match.values : null;
  },

  async prewarmCaches(ctx: DialectRuntimeContext, schemasInPlay: SchemaEntry[]) {
    const schemas = new Set(schemasInPlay.map(s => s.schemaName ?? ctx.activeSchema));
    await Promise.all([...schemas].map(sc => loadEnumTypes(ctx.connectionId, ctx.dbName, sc)));
  }
};
