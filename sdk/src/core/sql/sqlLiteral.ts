/**
 * Formats a JS value as a SQL literal for a human-readable preview — the
 * terminal console's log line, the grid Save preview dialog — never for
 * execution, which goes through the adapter's own parameterized query
 * separately and never sees this string.
 *
 * `NaN`/`Infinity` and `undefined` fall back to `NULL` rather than the bare
 * (invalid-SQL) tokens `String()` would otherwise produce; a `Date` or a
 * plain object (e.g. a JSON-column value that arrived unstringified) is
 * quoted rather than rendered as `[object Object]`. Everything else —
 * booleans included — keeps using `String()`: every dialect here accepts
 * bare `true`/`false`, so there's nothing to special-case.
 */
export function formatSqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (typeof value === 'object') return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
  return String(value);
}
