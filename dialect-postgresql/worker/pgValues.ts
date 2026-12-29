// ──────────────────────────────────────────────
// pgValues.ts — how PostgreSQL date/time values reach the results grid.
//
// node-postgres parses `timestamp` and `date` into a JS `Date` in the *process* zone. That is lossy for
// a wall clock: a value inside a DST gap (2026-03-08 02:30 in New York) is moved to 03:30, microseconds
// are cut to milliseconds, and the result depends on the zone the worker runs in. Those two types are
// therefore delivered as the exact text the server sent.
//
// `timestamptz` too: a `Date` loses the digits below a millisecond, so editing the day of a value cut them off, and an
// export wrote it as local time without an offset. The text has the offset of the session. `time` and `timetz` already
// arrive as text. `interval` does not: the driver parses it into a `PostgresInterval` object, which the grid would print as
// `[object Object]`, so it is delivered as the text the server sent ("1 year 2 mons 3 days 04:05:06").
//
// `json` and `jsonb` are text as well: JavaScript numbers round 12345678901234567890, which an edit of another key then
// saved, and the JSON value `null` was the same as SQL NULL.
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
const OID_JSON = 114;
const OID_JSONB = 3802;
const OID_TEXT_ARRAY: number = 1009;

const EXACT_TEXT_OIDS: ReadonlySet<number> = new Set([
  OID_DATE,
  OID_TIMESTAMP,
  OID_TIMESTAMPTZ,
  OID_INTERVAL,
  OID_JSON,
  OID_JSONB
]);

/**
 * json[], timestamp[], date[], timestamptz[], interval[], numeric[] and jsonb[]: the elements come out as strings, like
 * text[]. The driver builds dates, interval objects and rounded floats, so an array edited in the grid would save other
 * elements changed.
 */
const EXACT_ARRAY_OIDS: ReadonlySet<number> = new Set([199, 1115, 1182, 1185, 1187, 1231, 3807]);

const asText = (value: string): string => value;

/** Type-parser set for a user query: dates, intervals, JSON and the arrays of such values as exact text, everything else as the driver has it. */
export const pgUserQueryTypes = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (EXACT_TEXT_OIDS.has(oid)) return asText;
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
