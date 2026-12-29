import type { DialectId } from '@shared/types/connection.types';
import { getSqlSyntaxCapabilities } from '../dialects/sql-syntax/registry';

const isByte = (item: unknown): item is number =>
  Number.isInteger(item) && Number(item) >= 0 && Number(item) <= 255;

/** Bytes as hex; a Node Buffer that crossed IPC as JSON is `{ type: 'Buffer', data }`. */
export function bytesToHex(value: object): string | null {
  const { type, data } = value as { type?: unknown; data?: unknown };
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : value instanceof Uint8Array
        ? value
        : type === 'Buffer' &&
            Array.isArray(data) &&
            data.every(isByte) &&
            Object.keys(value).length === 2
          ? Uint8Array.from(data)
          : null;
  return bytes && Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Formats a JS value as a SQL literal for a human-readable preview — the
 * terminal console's log line, the grid Save preview dialog — never for
 * execution, which goes through the adapter's own parameterized query
 * separately and never sees this string.
 *
 * `NaN`/`Infinity` and `undefined` fall back to `NULL` rather than the bare
 * (invalid-SQL) tokens `String()` would otherwise produce; a `Date` or a
 * plain object (e.g. a JSON-column value that arrived unstringified) is
 * quoted rather than rendered as `[object Object]`. Bytes are the dialect's own
 * binary literal. Everything else —
 * booleans included — keeps using `String()`: every dialect here accepts
 * bare `true`/`false`, so there's nothing to special-case.
 */
export function formatSqlLiteral(value: unknown, dialect: DialectId): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (typeof value === 'object') {
    const hex = bytesToHex(value);
    if (hex !== null) return getSqlSyntaxCapabilities(dialect).valueEscape.binaryLiteral(hex);
    return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
  }
  return String(value);
}
