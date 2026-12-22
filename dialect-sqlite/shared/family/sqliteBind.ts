/**
 * SQLite has no boolean storage class, and better-sqlite3 refuses to bind a JS boolean
 * (`SQLite3 can only bind numbers, strings, bigints, buffers, and null`). D1 speaks the same
 * engine over JSON. The renderer sends booleans as booleans (right for server dialects and
 * SQL Server), so the SQLite family converts them to 0/1 right before binding.
 */
export function toSqliteBindValues(params: unknown[] | null | undefined): unknown[] {
  if (!Array.isArray(params)) return [];
  return params.map(value => (typeof value === 'boolean' ? (value ? 1 : 0) : value));
}
