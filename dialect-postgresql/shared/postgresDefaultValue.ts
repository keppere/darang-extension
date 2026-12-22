// Postgres's deparser (pg_get_expr, used to read a column's default back out of the catalog)
// decorates any literal that needed an explicit type coercion with a trailing "::type_name"
// cast — not just for enums: 'member'::user_role, '2024-01-01'::date, '{}'::jsonb, and typed
// VARCHAR defaults all come back this way. Left as-is, this raw form matches nothing in a
// dropdown of bare enum values and looks like an unrelated "default changed" on every edit.

/**
 * Strips a Postgres-deparsed `'literal'::type` (or a bare `'literal'` with no cast) down to the
 * bare literal, unescaping doubled single quotes. Anything that isn't a single quoted literal —
 * numbers, `TRUE`/`FALSE`, `NULL`, function calls like `now()` — passes through unchanged, since
 * those never carry this decoration and don't need unwrapping.
 */
export function stripPostgresDefaultCast(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^'((?:[^']|'')*)'(?:::.*)?$/);
  if (!match) return trimmed;
  return match[1].replace(/''/g, "'");
}
