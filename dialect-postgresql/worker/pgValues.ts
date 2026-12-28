// ──────────────────────────────────────────────
// pgValues.ts — how PostgreSQL date/time values reach the results grid.
//
// node-postgres parses `timestamp` and `date` into a JS `Date` in the *process* zone. That is lossy for
// a wall clock: a value inside a DST gap (2026-03-08 02:30 in New York) is moved to 03:30, microseconds
// are cut to milliseconds, and the result depends on the zone the worker runs in. Those two types are
// therefore delivered as the exact text the server sent.
//
// `timestamptz` stays a `Date`: it is an instant, so the parsed value is exact whatever the process zone
// (only digits below a millisecond are lost). `time` and `timetz` already arrive as text. `interval` does not:
// the driver parses it into a `PostgresInterval` object, which the grid would print as `[object Object]`,
// so it is delivered as the text the server sent ("1 year 2 mons 3 days 04:05:06").
//
// The override is passed per user query (`Query.types`), never to the Pool, so catalog reads and the
// explorer keep the driver's defaults.
// ──────────────────────────────────────────────

import { types as pgTypes } from 'pg';
import type { TemporalKind } from '@shared/types/query.types';

const OID_DATE = 1082;
const OID_TIME = 1083;
const OID_TIMESTAMP = 1114;
const OID_TIMESTAMPTZ = 1184;
const OID_TIMETZ = 1266;
const OID_INTERVAL = 1186;
const OID_TEXT_ARRAY: number = 1009;

/**
 * timestamp[], date[], timestamptz[], interval[] and numeric[]: the elements come out as strings, like text[]. The driver
 * builds dates, interval objects and rounded floats, so an array edited in the grid would save other elements changed.
 */
const EXACT_ARRAY_OIDS: ReadonlySet<number> = new Set([1115, 1182, 1185, 1187, 1231]);

const asText = (value: string): string => value;

/** Type-parser set for a user query: `timestamp`, `date` and `interval` and the arrays of such values as exact text, everything else as the driver has it. */
export const pgUserQueryTypes = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === OID_TIMESTAMP || oid === OID_DATE || oid === OID_INTERVAL) return asText;
    if (EXACT_ARRAY_OIDS.has(oid)) return pgTypes.getTypeParser(OID_TEXT_ARRAY, format);
    return pgTypes.getTypeParser(oid, format);
  }
};

/** What a result column of this type OID means for display, or undefined when it is not a date/time. */
export function pgTemporalKind(oid: number | undefined): TemporalKind | undefined {
  switch (oid) {
    case OID_TIMESTAMPTZ:
      return 'instant';
    case OID_TIMESTAMP:
      return 'wallclock';
    case OID_DATE:
      return 'date';
    case OID_TIME:
    case OID_TIMETZ:
      return 'time';
    default:
      return undefined;
  }
}
