// ──────────────────────────────────────────────
// duckdbValues — how a DuckDB value crosses into Darang.
//
// `getRowsJS()` is lossy (a DECIMAL becomes a number, temporal types become `Date`), so rows are read through
// the driver's JSON converter, which already gives exact text for DECIMAL, DATE, TIME, TIMESTAMP(_S/_MS/_NS/TZ),
// UUID and ENUM, and nested JSON for LIST, STRUCT, MAP and UNION. On top of it:
//   - integers follow the house rule: a `number` inside ±(2^53−1), a decimal digit string outside it. The JSON
//     converter stringifies *every* BIGINT/UBIGINT/HUGEINT/UHUGEINT, even `1`, so they are re-read from the raw
//     bigint here, at any nesting depth;
//   - a top-level BLOB column is the raw bytes (a Buffer). The converter's text form leaves a backslash
//     unescaped, so it cannot be turned back into bytes;
//   - a MAP with plain keys is an object and a nested UNION is `{ tag: value }`, the JSON forms DuckDB itself reads back;
//   - an INTERVAL is text, the way DuckDB prints it, not a `{months, days, micros}` object.
// ──────────────────────────────────────────────

import {
  DuckDBMapType,
  DuckDBTypeId,
  JsonDuckDBValueConverter,
  type DuckDBDataChunk,
  type DuckDBType,
  type DuckDBValue,
  type DuckDBValueConverter
} from '@duckdb/node-api';
import type { TemporalKind } from '@shared/types/query.types';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

/** A number inside the safe-integer range, otherwise the exact decimal digits. */
export function normalizeBigint(value: bigint): number | string {
  return value >= MIN_SAFE && value <= MAX_SAFE ? Number(value) : value.toString();
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** `1 year 2 days 03:00:00`, as DuckDB prints an interval. */
export function formatInterval(months: number, days: number, micros: bigint): string {
  const parts: string[] = [];
  const years = Math.trunc(months / 12);
  const restMonths = months % 12;
  if (years !== 0) parts.push(`${years} year${Math.abs(years) === 1 ? '' : 's'}`);
  if (restMonths !== 0) parts.push(`${restMonths} month${Math.abs(restMonths) === 1 ? '' : 's'}`);
  if (days !== 0) parts.push(`${days} day${Math.abs(days) === 1 ? '' : 's'}`);
  if (micros !== 0n || parts.length === 0) {
    const negative = micros < 0n;
    const abs = negative ? -micros : micros;
    const totalSeconds = Number(abs / 1_000_000n);
    const fraction = Number(abs % 1_000_000n);
    const time =
      `${pad(Math.trunc(totalSeconds / 3600))}:${pad(Math.trunc((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}` +
      (fraction ? `.${pad(fraction, 6).replace(/0+$/, '')}` : '');
    parts.push(negative ? `-${time}` : time);
  }
  return parts.join(' ');
}

const jsonConverter = JsonDuckDBValueConverter as unknown as DuckDBValueConverter<unknown>;

/** The years a JS `Date` can hold; DuckDB goes further. */
const MAX_DATE_MS = 8.64e15;

/**
 * An instant as DuckDB prints a TIMESTAMPTZ in a UTC session (`2024-02-29 10:34:56.123456+00`,
 * `0044-03-15 (BC) 01:02:03+00`), or null when a `Date` cannot hold it (infinity included). The driver's own text uses the process's time zone offset
 * (`+07` on a machine in Phnom Penh) whatever `SET TimeZone` says, so a value would read differently per machine.
 */
export function formatInstantUtc(total: bigint, unitsPerSecond: bigint): string | null {
  let seconds = total / unitsPerSecond;
  let fraction = total % unitsPerSecond;
  if (fraction < 0n) {
    fraction += unitsPerSecond;
    seconds -= 1n;
  }
  const ms = Number(seconds) * 1000;
  if (Math.abs(ms) > MAX_DATE_MS) return null;
  const date = new Date(ms);
  const fullYear = date.getUTCFullYear();
  // JS has a year 0, which is 1 BC.
  const [year, era] = fullYear > 0 ? [fullYear, ''] : [1 - fullYear, ' (BC)'];
  const digits = String(unitsPerSecond).length - 1;
  const frac =
    fraction === 0n ? '' : `.${String(fraction).padStart(digits, '0').replace(/0+$/, '')}`;
  return (
    `${pad(year, 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}${era} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}${frac}+00`
  );
}

const TEMPORAL_TYPES = new Set<DuckDBTypeId>([
  DuckDBTypeId.DATE,
  DuckDBTypeId.TIMESTAMP,
  DuckDBTypeId.TIMESTAMP_S,
  DuckDBTypeId.TIMESTAMP_MS,
  DuckDBTypeId.TIMESTAMP_NS,
  DuckDBTypeId.TIMESTAMP_TZ,
  DuckDBTypeId.TIMESTAMP_TZ_NS
]);

/** The smallest and largest value of these types are the infinities; the driver's converter prints some of them as a date. */
function infinityText(value: object): string | undefined {
  const [amount] = Object.values(value) as (number | bigint)[];
  const largest = typeof amount === 'bigint' ? 2n ** 63n - 1n : 2 ** 31 - 1;
  if (amount === largest) return 'infinity';
  return amount === -largest ? '-infinity' : undefined;
}

/** Key types whose value is plain text or a number, so a MAP over them can be a JSON object. */
const NESTED_KEYS = new Set<DuckDBTypeId>([
  DuckDBTypeId.LIST,
  DuckDBTypeId.ARRAY,
  DuckDBTypeId.STRUCT,
  DuckDBTypeId.MAP,
  DuckDBTypeId.UNION,
  DuckDBTypeId.BLOB
]);

/** The converter of the values inside a list, struct, map or union, and of every other value that is no union itself. */
const convertNested: DuckDBValueConverter<unknown> = (value, type) => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return normalizeBigint(value);
  if (type.typeId === DuckDBTypeId.INTERVAL) {
    const iv = value as unknown as { months: number; days: number; micros: bigint };
    return formatInterval(iv.months, iv.days, iv.micros);
  }
  if (TEMPORAL_TYPES.has(type.typeId)) {
    const infinity = infinityText(value as object);
    if (infinity) return infinity;
  }
  if (type.typeId === DuckDBTypeId.TIMESTAMP_TZ) {
    const micros = (value as unknown as { micros: bigint }).micros;
    const text = formatInstantUtc(micros, 1_000_000n);
    if (text !== null) return text;
  }
  if (type.typeId === DuckDBTypeId.TIMESTAMP_TZ_NS) {
    const nanos = (value as unknown as { nanos: bigint }).nanos;
    const text = formatInstantUtc(nanos, 1_000_000_000n);
    if (text !== null) return text;
  }
  const converted = jsonConverter(value, type, convertNested);
  if (type instanceof DuckDBMapType && !NESTED_KEYS.has(type.keyType.typeId)) {
    const entries = converted as { key: unknown; value: unknown }[];
    return Object.fromEntries(entries.map(entry => [String(entry.key), entry.value]));
  }
  if (type.typeId === DuckDBTypeId.UNION) {
    const member = converted as { tag: string; value: unknown };
    return { [member.tag]: member.value };
  }
  return converted;
};

/** The converter every result goes through. The grid knows the `{ tag, value }` of a UNION column and shows its value. */
export const duckdbValueConverter: DuckDBValueConverter<unknown> = (value, type) =>
  type.typeId === DuckDBTypeId.UNION && value !== null && value !== undefined
    ? jsonConverter(value, type, convertNested)
    : convertNested(value, type, convertNested);

/** Indexes of the columns that are a plain BLOB (not a list or struct of them). */
export function blobColumns(types: readonly DuckDBType[]): number[] {
  const out: number[] = [];
  types.forEach((t, i) => {
    if (t.typeId === DuckDBTypeId.BLOB) out.push(i);
  });
  return out;
}

/**
 * The rows of one chunk as arrays of Darang values, in column order. BLOB columns are read again from the raw
 * values so they are bytes, not escaped text.
 */
export function convertChunkRows(
  chunk: DuckDBDataChunk,
  types: readonly DuckDBType[]
): unknown[][] {
  const rows = chunk.convertRows(duckdbValueConverter) as unknown[][];
  for (const col of blobColumns(types)) {
    const raw = chunk.getColumnValues(col) as unknown as Array<{ bytes: Uint8Array } | null>;
    for (let r = 0; r < rows.length; r++) {
      const cell = raw[r];
      rows[r][col] = cell ? Buffer.from(cell.bytes) : null;
    }
  }
  return rows;
}

/** Row arrays as objects keyed by the (de-duplicated) column names. */
export function rowsToObjects<T>(rows: unknown[][], names: readonly string[]): T[] {
  return rows.map(row => {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < names.length; i++) obj[names[i]] = row[i];
    return obj as T;
  });
}

/** The type name shown in the grid header and used by the type catalog: `DECIMAL(10,2)`, `BIGINT[]`, `JSON`. */
export function fieldTypeName(type: DuckDBType): string {
  // BIT is a string of bits here; under that name the grid takes it for a flag and shows a checkbox.
  if (type.typeId === DuckDBTypeId.BIT) return 'BITSTRING';
  return type.alias ?? type.toString();
}

/** What a date/time column means, so the grid decides how to display it. */
export function temporalKind(type: DuckDBType): TemporalKind | undefined {
  switch (type.typeId) {
    case DuckDBTypeId.TIMESTAMP:
    case DuckDBTypeId.TIMESTAMP_S:
    case DuckDBTypeId.TIMESTAMP_MS:
    case DuckDBTypeId.TIMESTAMP_NS:
      return 'wallclock';
    case DuckDBTypeId.TIMESTAMP_TZ:
    case DuckDBTypeId.TIMESTAMP_TZ_NS:
      return 'instant';
    case DuckDBTypeId.DATE:
      return 'date';
    case DuckDBTypeId.TIME:
    case DuckDBTypeId.TIME_TZ:
      return 'time';
    default:
      return undefined;
  }
}

/** A JS value as the DuckDB parameter it binds as (a prepared statement's 1-based index). */
export function bindParameters(
  prepared: {
    bindNull(i: number): void;
    bindBoolean(i: number, v: boolean): void;
    bindInteger(i: number, v: number): void;
    bindBigInt(i: number, v: bigint): void;
    bindHugeInt(i: number, v: bigint): void;
    bindDouble(i: number, v: number): void;
    bindVarchar(i: number, v: string): void;
    bindBlob(i: number, v: Uint8Array): void;
  },
  values: readonly unknown[]
): void {
  values.forEach((v, idx) => {
    const i = idx + 1;
    if (v === null || v === undefined) prepared.bindNull(i);
    else if (typeof v === 'boolean') prepared.bindBoolean(i, v);
    else if (typeof v === 'number') {
      if (!Number.isInteger(v)) prepared.bindDouble(i, v);
      else if (Math.abs(v) <= 2_147_483_647) prepared.bindInteger(i, v);
      else prepared.bindBigInt(i, BigInt(v));
    } else if (typeof v === 'bigint') {
      if (v >= -(2n ** 63n) && v < 2n ** 63n) prepared.bindBigInt(i, v);
      else prepared.bindHugeInt(i, v);
    } else if (typeof v === 'string') prepared.bindVarchar(i, v);
    else if (v instanceof Uint8Array) prepared.bindBlob(i, v);
    else if (v instanceof Date) prepared.bindVarchar(i, v.toISOString());
    else prepared.bindVarchar(i, JSON.stringify(v));
  });
}

export type { DuckDBValue };
