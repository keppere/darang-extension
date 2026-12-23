// ──────────────────────────────────────────────
// mssqlValues.ts — exact text for the SQL Server values tedious hands back as lossy JavaScript values.
//
// tedious (useUTC: true) returns every date/time type as a Date whose UTC fields are the stored wall clock,
// with the sub-millisecond digits parked in a hidden `nanosecondsDelta`. Anything that formats such a Date
// with the *local* getters shows the wrong time in every time zone but UTC, and drops the 100 ns digits.
// Turning it into text here, once, keeps the grid, edits and exports identical in every time zone.
// ──────────────────────────────────────────────

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

function datePart(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function timePart(d: Date, digits: number): string {
  const base = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  if (digits <= 0) return base;
  // 100 ns units inside the second: whole milliseconds, plus the hidden sub-millisecond part.
  const delta = (d as Date & { nanosecondsDelta?: number }).nanosecondsDelta ?? 0;
  const units = d.getUTCMilliseconds() * 10000 + Math.round(delta * 1e7);
  return `${base}.${pad(units, 7).slice(0, Math.min(digits, 7))}`;
}

/**
 * The exact text of a date/time value tedious returned as a Date, or the value untouched when it is not
 * one of those types. `scale` is the column's fractional-second digits (datetime2/time/datetimeoffset).
 * A datetimeoffset keeps the instant but not its original offset (the driver drops it), so it is shown
 * normalised to +00:00.
 */
export function exactTemporalValue(
  value: unknown,
  typeName: string | undefined,
  scale: number | undefined,
  dataLength?: number
): unknown {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return value;
  switch ((typeName ?? '').toLowerCase()) {
    case 'date':
      return datePart(value);
    case 'time':
      return timePart(value, scale ?? 7);
    case 'datetime2':
      return `${datePart(value)} ${timePart(value, scale ?? 7)}`;
    case 'datetimeoffset':
      return `${datePart(value)} ${timePart(value, scale ?? 7)} +00:00`;
    case 'smalldatetime':
      return `${datePart(value)} ${timePart(value, 0)}`;
    case 'datetime':
    case 'datetimen':
      // DATETIMEN is datetime (8 bytes) or smalldatetime (4 bytes).
      return `${datePart(value)} ${timePart(value, dataLength === 4 ? 0 : 3)}`;
    default:
      return value;
  }
}

/**
 * decimal/numeric arrive as a JavaScript number, which holds ~15-17 significant digits. Beyond that
 * exponent notation (`1.2345678901234567e+27`) is useless to read, so write the digits out instead,
 * zero-padded after the 17th because the rest was never delivered. Smaller values stay numbers.
 */
export function plainLargeNumber(value: unknown, typeName: string | undefined): unknown {
  const t = (typeName ?? '').toLowerCase();
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  if (t !== 'decimal' && t !== 'decimaln' && t !== 'numeric' && t !== 'numericn') return value;
  if (Math.abs(value) < 1e15) return value;

  const [mantissa, exp] = value.toExponential(16).split('e');
  const sign = mantissa.startsWith('-') ? '-' : '';
  const digits = mantissa.replace('-', '').replace('.', '').replace(/0+$/, '');
  const e = Number(exp);
  if (e < digits.length - 1) {
    const point = e + 1;
    return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  return `${sign}${digits}${'0'.repeat(e - digits.length + 1)}`;
}

/**
 * ISO-8601 (UTC) text for a datetime that came back as exact wall-clock text (`2026-01-31 10:20:30.123`)
 * or, from a path that bypasses the conversion, as a Date. The wall clock is read as UTC, as it always was.
 */
export function wallClockToIso(value: unknown): string | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?/.exec(String(value ?? ''));
  if (!m) return undefined;
  const d = new Date(`${m[1]}T${m[2]}${(m[3] ?? '').slice(0, 4)}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
