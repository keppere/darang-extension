import type { DialectId } from '@shared/types/connection.types';
import { getSqlSyntaxCapabilities } from '../dialects/sql-syntax/registry';
import { sqlValueStrategy } from './sqlValueLiteral';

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
 * binary literal, and with the type of its column a value is what the save writes for it. Everything else —
 * booleans included — keeps using `String()`: every dialect here accepts
 * bare `true`/`false`, so there's nothing to special-case.
 */
export function formatSqlLiteral(value: unknown, dialect: DialectId, columnType?: string): string {
  if (value === null || value === undefined) return 'NULL';
  const inline = sqlValueStrategy(dialect).inlineSql(value, columnType);
  if (inline !== null) return inline;
  const { backslashEscapes, binaryLiteral, unicodeStringPrefix } =
    getSqlSyntaxCapabilities(dialect).valueEscape;
  // eslint-disable-next-line no-control-regex -- ASCII text needs no Unicode prefix
  const prefix = (text: string) => (/[^\x00-\x7f]/.test(text) ? unicodeStringPrefix : '');
  const quoted = (text: string) =>
    `${prefix(text)}'${(backslashEscapes ? text.replaceAll('\\', '\\\\') : text).replaceAll("'", "''")}'`;
  if (typeof value === 'string') return quoted(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (typeof value === 'object') {
    const hex = bytesToHex(value);
    if (hex !== null) return binaryLiteral(hex);
    return quoted(JSON.stringify(value));
  }
  return String(value);
}
