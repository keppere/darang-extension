// ──────────────────────────────────────────────
// dashboard.ts — Utility functions for dashboards (macro parsing, variable resolution, date formatting)
// ──────────────────────────────────────────────

import type {
  DashboardVariable,
  DashboardWidgetOutput,
  DashboardWidget,
  DashboardWidgetType,
  GlobalTimeRange
} from '@shared/types/query.types';
import { getSqlSyntaxCapabilities } from '@host/renderer/dialects';

/**
 * Normalizes a time zone identifier. Returns `undefined` for undefined, empty string,
 * 'local', and any identifier rejected by Intl.DateTimeFormat (never throws).
 * Otherwise returns the valid time zone id (e.g. 'UTC', 'Asia/Tokyo').
 */
export function normalizeTimezone(timezone?: string): string | undefined {
  if (!timezone || timezone === 'local') return undefined;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return timezone;
  } catch {
    return undefined;
  }
}

/** The machine's IANA zone id, 'UTC' when the runtime cannot tell. */
function localTimezoneId(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
  weekday: number; // 0 (Sun) to 6 (Sat)
}

export interface ZonedWallClockParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond?: number;
}

/**
 * Extracts wall-clock date and time parts for an instant in the specified time zone.
 */
export function zonedParts(date: Date, timezone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
    hourCycle: 'h23'
  });
  const parts = formatter.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;

  for (const p of parts) {
    switch (p.type) {
      case 'year':
        year = parseInt(p.value, 10);
        break;
      case 'month':
        month = parseInt(p.value, 10);
        break;
      case 'day':
        day = parseInt(p.value, 10);
        break;
      case 'hour':
        hour = parseInt(p.value, 10) % 24;
        break;
      case 'minute':
        minute = parseInt(p.value, 10);
        break;
      case 'second':
        second = parseInt(p.value, 10);
        break;
      case 'weekday':
        weekday = WEEKDAY_MAP[p.value] ?? 0;
        break;
    }
  }

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    millisecond: date.getMilliseconds(),
    weekday
  };
}

function wallClockUtc(t: number, timezone: string): number {
  const zp = zonedParts(new Date(t), timezone);
  return Date.UTC(zp.year, zp.month - 1, zp.day, zp.hour, zp.minute, zp.second, zp.millisecond);
}

/**
 * Converts a wall-clock date and time in a specified time zone to an absolute Date instant.
 * Resolves the offset by iterating; for ambiguous times (DST overlap), uses the first occurrence;
 * for times that fall in a DST gap (spring-forward), uses the first valid instant after it.
 */
export function zonedWallClockToDate(parts: ZonedWallClockParts, timezone: string): Date {
  const targetWallUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    parts.millisecond ?? 0
  );

  const getOffset = (t: number) => wallClockUtc(t, timezone) - t;

  let t = targetWallUtc - getOffset(targetWallUtc);
  let off = getOffset(t);
  t = targetWallUtc - off;

  const wall = wallClockUtc(t, timezone);
  if (wall === targetWallUtc) {
    // Check for earlier ambiguous occurrence (DST fall-back)
    for (const delta of [7200000, 3600000, 1800000]) {
      const candOff = getOffset(t - delta);
      if (candOff !== off) {
        const candidateT = targetWallUtc - candOff;
        if (candidateT < t && wallClockUtc(candidateT, timezone) === targetWallUtc) {
          t = candidateT;
          off = candOff;
        }
      }
    }
    return new Date(t);
  }

  // Wall time does not match: we are in a DST gap (spring-forward).
  // t and (targetWallUtc - getOffset(t)) oscillate across the gap.
  const t0 = t;
  const off0 = getOffset(t0);
  const t1 = targetWallUtc - off0;
  const off1 = getOffset(t1);

  let low = Math.min(t0, t1);
  let high = Math.max(t0, t1);
  const targetOffset = t0 > t1 ? off0 : off1;

  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (getOffset(mid) === targetOffset) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }

  return new Date(low);
}

function shiftZonedDays(
  parts: ZonedParts,
  days: number,
  hourOverride?: number,
  minuteOverride?: number,
  secondOverride?: number,
  millisecondOverride?: number
): ZonedWallClockParts {
  const d = new Date(
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day + days,
      hourOverride ?? parts.hour,
      minuteOverride ?? parts.minute,
      secondOverride ?? parts.second,
      millisecondOverride ?? parts.millisecond
    )
  );
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    millisecond: d.getUTCMilliseconds()
  };
}

function shiftZonedMonths(parts: ZonedParts, months: number): ZonedWallClockParts {
  const totalMonths = parts.year * 12 + (parts.month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth0 = ((totalMonths % 12) + 12) % 12;
  const maxDays = new Date(Date.UTC(targetYear, targetMonth0 + 1, 0)).getUTCDate();
  const targetDay = Math.min(parts.day, maxDays);
  return {
    year: targetYear,
    month: targetMonth0 + 1,
    day: targetDay,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
    millisecond: parts.millisecond
  };
}

const ISO_INSTANT_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/i;

/**
 * Returns true if str is a valid ISO 8601 UTC instant string (e.g. '2025-01-01T00:00:00.000Z').
 */
export function isIsoInstant(str: unknown): str is string {
  if (typeof str !== 'string') return false;
  return ISO_INSTANT_REGEX.test(str) && !Number.isNaN(Date.parse(str));
}

/**
 * Validates an absolute time range string in the format '<from>/<to>'.
 * Both ends must be valid ISO 8601 UTC instants and from < to.
 */
export function isValidAbsoluteRange(range?: string | null): boolean {
  if (!range || typeof range !== 'string') return false;
  const parts = range.split('/');
  if (parts.length !== 2) return false;
  const [fromStr, toStr] = parts;
  if (!isIsoInstant(fromStr) || !isIsoInstant(toStr)) return false;
  const fromTime = Date.parse(fromStr);
  const toTime = Date.parse(toStr);
  return fromTime < toTime;
}

/**
 * Formats a Date as 'YYYY-MM-DD HH:mm:ss' (if includeSeconds) or 'YYYY-MM-DD HH:mm'
 * in the specified time zone (or machine local time if undefined).
 */
export function formatWallClock(date: Date, timezone?: string, includeSeconds = false): string {
  const pad = (num: number) => String(num).padStart(2, '0');
  const normalized = normalizeTimezone(timezone);
  if (normalized) {
    const p = zonedParts(date, normalized);
    const base = `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
    return includeSeconds ? `${base}:${pad(p.second)}` : base;
  }
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const base = `${year}-${month}-${day} ${hours}:${minutes}`;
  return includeSeconds ? `${base}:${pad(date.getSeconds())}` : base;
}

/**
 * Parses a wall-clock date string ('YYYY-MM-DD HH:mm:ss' or 'YYYY-MM-DD HH:mm') in the specified timezone
 * into a Date instant using zonedWallClockToDate. Returns null if invalid or malformed.
 */
export function parseWallClockToDate(str: string, timezone?: string): Date | null {
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const hour = parseInt(match[4], 10);
  const minute = parseInt(match[5], 10);
  const second = match[6] !== undefined ? parseInt(match[6], 10) : 0;

  if (month < 1 || month > 12) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;

  const maxDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > maxDays) return null;

  const normalizedTz = normalizeTimezone(timezone) ?? localTimezoneId();
  try {
    const date = zonedWallClockToDate(
      { year, month, day, hour, minute, second, millisecond: 0 },
      normalizedTz
    );
    if (Number.isNaN(date.getTime())) return null;
    return date;
  } catch {
    return null;
  }
}

const RELATIVE_RANGE_LABELS: Record<string, string> = {
  '5m': 'Last 5 minutes',
  '15m': 'Last 15 minutes',
  '30m': 'Last 30 minutes',
  '1h': 'Last 1 hour',
  '3h': 'Last 3 hours',
  '6h': 'Last 6 hours',
  '12h': 'Last 12 hours',
  '24h': 'Last 24 hours',
  '2d': 'Last 2 days',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '6M': 'Last 6 months',
  '1y': 'Last 1 year',
  '2y': 'Last 2 years',
  '5y': 'Last 5 years',
  today: 'Today so far',
  thisWeek: 'This week so far',
  thisMonth: 'This month so far',
  thisYear: 'This year so far',
  yesterday: 'Yesterday',
  dayBeforeYesterday: 'Day before yesterday',
  thisDayLastWeek: 'This day last week',
  previousWeek: 'Previous week',
  previousMonth: 'Previous month',
  previousYear: 'Previous year'
};

/**
 * Returns a user-facing label for a time range string.
 * For absolute ranges, formats as 'YYYY-MM-DD HH:mm → YYYY-MM-DD HH:mm (<zone>)'.
 * For relative ranges, returns the preset label or the raw key.
 */
export function formatTimeRangeLabel(
  range: string,
  timezone?: string,
  presets?: { value: string; label: string }[]
): string {
  if (isValidAbsoluteRange(range)) {
    const { from, to } = resolveTimeRange(range, timezone);
    const fromStr = formatWallClock(from, timezone, false);
    const toStr = formatWallClock(to, timezone, false);
    const zone = timezone || 'local';
    return `${fromStr} → ${toStr} (${zone})`;
  }
  if (presets) {
    const match = presets.find(p => p.value === range);
    if (match) return match.label;
  }
  return RELATIVE_RANGE_LABELS[range] ?? range;
}

/**
 * Resolves a human-readable time range string (e.g. '1h', '24h', '30d') or absolute interval
 * ('<from>/<to>') or GlobalTimeRange object to absolute Date boundaries.
 */
export function resolveTimeRange(
  range: string | GlobalTimeRange,
  timezone?: string
): { from: Date; to: Date } {
  if (typeof range === 'object' && range !== null) {
    if (range.relative) {
      return resolveTimeRange(range.relative, timezone);
    }
    if (range.from && range.to && isValidAbsoluteRange(`${range.from}/${range.to}`)) {
      return {
        from: new Date(range.from),
        to: new Date(range.to)
      };
    }
    const now = new Date();
    return {
      from: new Date(now.getTime() - 3600 * 1000),
      to: now
    };
  }

  if (typeof range === 'string' && isValidAbsoluteRange(range)) {
    const [fromStr, toStr] = range.split('/');
    return {
      from: new Date(fromStr),
      to: new Date(toStr)
    };
  }

  // No (or an unknown) zone means the machine's own zone, read through Intl so that a single
  // implementation serves both cases.
  const normalizedTz = normalizeTimezone(timezone) ?? localTimezoneId();

  let to = new Date();
  let from = new Date(to.getTime());
  const nowParts = zonedParts(to, normalizedTz);

  const rangeKey = typeof range === 'string' ? range : '';

  switch (rangeKey) {
    // --- Minutes & Hours (zone independent elapsed ranges) ---
    case '5m':
      from = new Date(to.getTime() - 5 * 60 * 1000);
      break;
    case '15m':
      from = new Date(to.getTime() - 15 * 60 * 1000);
      break;
    case '30m':
      from = new Date(to.getTime() - 30 * 60 * 1000);
      break;
    case '1h':
      from = new Date(to.getTime() - 60 * 60 * 1000);
      break;
    case '3h':
      from = new Date(to.getTime() - 3 * 3600 * 1000);
      break;
    case '6h':
      from = new Date(to.getTime() - 6 * 3600 * 1000);
      break;
    case '12h':
      from = new Date(to.getTime() - 12 * 3600 * 1000);
      break;
    case '24h':
      from = new Date(to.getTime() - 24 * 3600 * 1000);
      break;

    // --- Days, Months & Years (wall-clock time of day preserved in the zone) ---
    case '2d':
      from = zonedWallClockToDate(shiftZonedDays(nowParts, -2), normalizedTz);
      break;
    case '7d':
      from = zonedWallClockToDate(shiftZonedDays(nowParts, -7), normalizedTz);
      break;
    case '30d':
      from = zonedWallClockToDate(shiftZonedDays(nowParts, -30), normalizedTz);
      break;
    case '90d':
      from = zonedWallClockToDate(shiftZonedDays(nowParts, -90), normalizedTz);
      break;
    case '6M':
      from = zonedWallClockToDate(shiftZonedMonths(nowParts, -6), normalizedTz);
      break;
    case '1y':
      from = zonedWallClockToDate(shiftZonedMonths(nowParts, -12), normalizedTz);
      break;
    case '2y':
      from = zonedWallClockToDate(shiftZonedMonths(nowParts, -24), normalizedTz);
      break;
    case '5y':
      from = zonedWallClockToDate(shiftZonedMonths(nowParts, -60), normalizedTz);
      break;

    // --- "So Far" ---
    case 'today':
      from = zonedWallClockToDate(
        {
          year: nowParts.year,
          month: nowParts.month,
          day: nowParts.day,
          hour: 0,
          minute: 0,
          second: 0,
          millisecond: 0
        },
        normalizedTz
      );
      break;
    case 'thisWeek': {
      const daysToMonday = nowParts.weekday === 0 ? 6 : nowParts.weekday - 1;
      from = zonedWallClockToDate(
        shiftZonedDays(nowParts, -daysToMonday, 0, 0, 0, 0),
        normalizedTz
      );
      break;
    }
    case 'thisMonth':
      from = zonedWallClockToDate(
        {
          year: nowParts.year,
          month: nowParts.month,
          day: 1,
          hour: 0,
          minute: 0,
          second: 0,
          millisecond: 0
        },
        normalizedTz
      );
      break;
    case 'thisYear':
      from = zonedWallClockToDate(
        {
          year: nowParts.year,
          month: 1,
          day: 1,
          hour: 0,
          minute: 0,
          second: 0,
          millisecond: 0
        },
        normalizedTz
      );
      break;

    // --- Previous Periods ---
    case 'yesterday':
      from = zonedWallClockToDate(shiftZonedDays(nowParts, -1, 0, 0, 0, 0), normalizedTz);
      to = zonedWallClockToDate(shiftZonedDays(nowParts, -1, 23, 59, 59, 999), normalizedTz);
      break;
    case 'dayBeforeYesterday':
      from = zonedWallClockToDate(shiftZonedDays(nowParts, -2, 0, 0, 0, 0), normalizedTz);
      to = zonedWallClockToDate(shiftZonedDays(nowParts, -2, 23, 59, 59, 999), normalizedTz);
      break;
    case 'thisDayLastWeek':
      from = zonedWallClockToDate(shiftZonedDays(nowParts, -7, 0, 0, 0, 0), normalizedTz);
      to = zonedWallClockToDate(shiftZonedDays(nowParts, -7, 23, 59, 59, 999), normalizedTz);
      break;
    case 'previousWeek': {
      const daysToMonday = nowParts.weekday === 0 ? 6 : nowParts.weekday - 1;
      from = zonedWallClockToDate(
        shiftZonedDays(nowParts, -daysToMonday - 7, 0, 0, 0, 0),
        normalizedTz
      );
      to = zonedWallClockToDate(
        shiftZonedDays(nowParts, -daysToMonday - 1, 23, 59, 59, 999),
        normalizedTz
      );
      break;
    }
    case 'previousMonth': {
      const totalMonths = nowParts.year * 12 + (nowParts.month - 1) - 1;
      const prevYear = Math.floor(totalMonths / 12);
      const prevMonth0 = ((totalMonths % 12) + 12) % 12;
      const maxDays = new Date(Date.UTC(prevYear, prevMonth0 + 1, 0)).getUTCDate();
      from = zonedWallClockToDate(
        {
          year: prevYear,
          month: prevMonth0 + 1,
          day: 1,
          hour: 0,
          minute: 0,
          second: 0,
          millisecond: 0
        },
        normalizedTz
      );
      to = zonedWallClockToDate(
        {
          year: prevYear,
          month: prevMonth0 + 1,
          day: maxDays,
          hour: 23,
          minute: 59,
          second: 59,
          millisecond: 999
        },
        normalizedTz
      );
      break;
    }
    case 'previousYear': {
      const prevYear = nowParts.year - 1;
      from = zonedWallClockToDate(
        {
          year: prevYear,
          month: 1,
          day: 1,
          hour: 0,
          minute: 0,
          second: 0,
          millisecond: 0
        },
        normalizedTz
      );
      to = zonedWallClockToDate(
        {
          year: prevYear,
          month: 12,
          day: 31,
          hour: 23,
          minute: 59,
          second: 59,
          millisecond: 999
        },
        normalizedTz
      );
      break;
    }

    default: {
      const match = rangeKey.match(/^now-(\d+)([smhdwMy])$/);
      if (match) {
        const val = parseInt(match[1], 10);
        const unit = match[2];
        switch (unit) {
          case 's':
            from = new Date(to.getTime() - val * 1000);
            break;
          case 'm':
            from = new Date(to.getTime() - val * 60 * 1000);
            break;
          case 'h':
            from = new Date(to.getTime() - val * 3600 * 1000);
            break;
          case 'd':
            from = zonedWallClockToDate(shiftZonedDays(nowParts, -val), normalizedTz);
            break;
          case 'w':
            from = zonedWallClockToDate(shiftZonedDays(nowParts, -val * 7), normalizedTz);
            break;
          case 'M':
            from = zonedWallClockToDate(shiftZonedMonths(nowParts, -val), normalizedTz);
            break;
          case 'y':
            from = zonedWallClockToDate(shiftZonedMonths(nowParts, -val * 12), normalizedTz);
            break;
        }
      } else {
        from = new Date(to.getTime() - 3600 * 1000);
      }
      break;
    }
  }

  return { from, to };
}

/**
 * Formats a Date instant as 'YYYY-MM-DD HH:mm:ss' in the given time zone (or machine local time if undefined).
 */
export function formatTimestamp(date: Date, timezone?: string): string {
  const pad = (num: number) => String(num).padStart(2, '0');
  const normalized = normalizeTimezone(timezone);
  if (normalized) {
    const p = zonedParts(date, normalized);
    return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
  }
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * Formats a Date instant as an ISO 8601 string with Z for ES|QL (e.g. '2025-06-01T10:00:00Z').
 */
export function formatEsqlTimestamp(date: Date): string {
  return date.toISOString().replace(/\.000Z$/, 'Z');
}

function formatUtcWallClock(ms: number): string {
  const pad = (num: number) => String(num).padStart(2, '0');
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  const month = pad(d.getUTCMonth() + 1);
  const day = pad(d.getUTCDate());
  const hours = pad(d.getUTCHours());
  const minutes = pad(d.getUTCMinutes());
  const seconds = pad(d.getUTCSeconds());
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * Formats time range boundaries [fromDate, toDate] as wall-clock timestamp strings.
 * When a fall-back DST transition occurs inside the window (zone UTC offset decreases),
 * the printed literals are widened to the union of all wall-clock values that occurred
 * during the elapsed window, preventing rows in the repeated hour from being excluded.
 */
function formatMacroTimeBounds(
  fromDate: Date,
  toDate: Date,
  timezone?: string
): { fromStr: string; toStr: string } {
  const defaultFrom = formatTimestamp(fromDate, timezone);
  const defaultTo = formatTimestamp(toDate, timezone);

  const t0 = fromDate.getTime();
  const t1 = toDate.getTime();
  if (t0 >= t1) {
    return { fromStr: defaultFrom, toStr: defaultTo };
  }

  const tz = normalizeTimezone(timezone) ?? localTimezoneId();
  const o0 = wallClockUtc(t0, tz) - t0;
  const o1 = wallClockUtc(t1, tz) - t1;

  if (o0 <= o1) {
    return { fromStr: defaultFrom, toStr: defaultTo };
  }

  // Fall-back transition inside the window: find transition instant T to the second by bisection
  let low = Math.floor(t0 / 1000);
  let high = Math.ceil(t1 / 1000);
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (wallClockUtc(mid * 1000, tz) - mid * 1000 === o0) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  const T = low * 1000;
  const transOffsetAfter = wallClockUtc(T, tz) - T;
  const wallFrom = wallClockUtc(t0, tz);
  const wallTo = wallClockUtc(t1, tz);

  const fromWallMs = Math.min(wallFrom, T + transOffsetAfter);
  const toWallMs = Math.max(T + o0, wallTo);

  return {
    fromStr: formatUtcWallClock(fromWallMs),
    toStr: formatUtcWallClock(toWallMs)
  };
}

/** The language a widget's query is written in. */
export type WidgetQueryMode = NonNullable<DashboardWidget['queryMode']>;

/**
 * Replaces $__timeFrom() and $__timeTo() macros with database-friendly timestamp string literals
 * formatted as 'YYYY-MM-DD HH:mm:ss' in the specified time zone (or local time) for SQL,
 * or double-quoted ISO 8601 strings with Z (e.g. "2025-06-01T10:00:00Z") for ES|QL and Query DSL.
 */
export function replaceTimeVariables(
  sql: string,
  fromDate: Date,
  toDate: Date,
  timezone?: string,
  mode?: WidgetQueryMode
): string {
  const quotesAsJson = mode === 'esql' || mode === 'dsl';
  let fromStr: string;
  let toStr: string;
  if (quotesAsJson) {
    fromStr = `"${formatEsqlTimestamp(fromDate)}"`;
    toStr = `"${formatEsqlTimestamp(toDate)}"`;
  } else {
    const bounds = formatMacroTimeBounds(fromDate, toDate, timezone);
    fromStr = `'${bounds.fromStr}'`;
    toStr = `'${bounds.toStr}'`;
  }

  return sql
    .replace(/(?:\$\{__timeFrom\(\)\}|\$__timeFrom\(\))/g, fromStr)
    .replace(/(?:\$\{__timeTo\(\)\}|\$__timeTo\(\))/g, toStr);
}

/**
 * Replaces ${__timeFilter(column)} and $__timeFilter(column) macros with explicit SQL or ES|QL datetime range clauses.
 * e.g., column BETWEEN '2026-07-28 00:00:00' AND '2026-07-28 23:59:59' for SQL,
 * or col >= "2026-07-28T00:00:00Z" AND col <= "2026-07-28T23:59:59Z" for ES|QL,
 * or a `range` clause for Query DSL.
 */
function expandTimeFilterMacro(
  sql: string,
  fromDate: Date,
  toDate: Date,
  timezone?: string,
  mode?: WidgetQueryMode
): string {
  const quotesAsJson = mode === 'esql' || mode === 'dsl';
  let fromStr: string;
  let toStr: string;
  if (quotesAsJson) {
    fromStr = `"${formatEsqlTimestamp(fromDate)}"`;
    toStr = `"${formatEsqlTimestamp(toDate)}"`;
  } else {
    const bounds = formatMacroTimeBounds(fromDate, toDate, timezone);
    fromStr = `'${bounds.fromStr}'`;
    toStr = `'${bounds.toStr}'`;
  }

  const regex = /(?:\$\{__timeFilter\(([^)]+)\)\}|\$__timeFilter\(([^)]+)\))/g;
  return sql.replace(regex, (_, col1, col2) => {
    const col = (col1 || col2 || '').trim();
    if (mode === 'dsl')
      return `{"range":{${JSON.stringify(col)}:{"gte":${fromStr},"lte":${toStr}}}}`;
    if (quotesAsJson) {
      return `${col} >= ${fromStr} AND ${col} <= ${toStr}`;
    }
    return `${col} BETWEEN ${fromStr} AND ${toStr}`;
  });
}

/**
 * Parses an interval string (e.g. '5m', '1h', '24h', '30d', or pure seconds integer) to seconds.
 */
export function parseIntervalToSeconds(interval: string): number {
  const trimmed = interval.trim();

  // Check if it's already a numeric seconds value
  if (/^\d+$/.test(trimmed)) {
    return parseInt(trimmed, 10);
  }

  const match = trimmed.match(/^(\d+)([smhd])$/);
  if (!match) return 3600; // default 1 hour

  const val = parseInt(match[1], 10);
  const unit = match[2];

  switch (unit) {
    case 's':
      return val;
    case 'm':
      return val * 60;
    case 'h':
      return val * 3600;
    case 'd':
      return val * 86400;
    default:
      return 3600;
  }
}

/**
 * Escapes a string value for safe inclusion in SQL queries.
 * Replaces single quotes `'` with `''`.
 * If dialect has backslashEscapes capability (MySQL), escapes backslashes `\` with `\\` first.
 * Removes NUL characters (\u0000) always.
 */
function escapeSqlString(value: string, dialect?: string): string {
  let cleaned = String(value).replace(/\0/g, '');

  let backslashEscapes = false;
  // A dialect that is not installed reads with the ANSI rules.
  if (dialect) {
    backslashEscapes = getSqlSyntaxCapabilities(dialect).valueEscape.backslashEscapes;
  }

  if (backslashEscapes) {
    cleaned = cleaned.replace(/\\/g, '\\\\');
  }

  return cleaned.replace(/'/g, "''");
}

/**
 * Escapes a string value for safe inclusion in double-quoted ES|QL strings.
 * Backslashes \ and double quotes " are escaped with a leading backslash, line breaks and tabs as \n \r \t.
 * Removes NUL characters (\u0000) always.
 */
function escapeEsqlString(value: string): string {
  const cleaned = String(value).replace(/\0/g, '');
  // An ES|QL string literal cannot contain a raw line break.
  return cleaned
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/**
 * Formats a variable value according to requested format specifier or multi-select state.
 * All formats escape the value(s) with escapeSqlString (or escapeEsqlString in ES|QL mode) except 'raw', which stays unescaped (explicit opt-in).
 * Formats supported:
 * - csv: val1,val2,val3 (escaped)
 * - sqlquote: 'val1', 'val2', 'val3' (escaped and single-quoted in SQL, double-quoted in ES|QL)
 * - regex: (val1|val2|val3) (regex-escaped then SQL/ES|QL-escaped)
 * - pipe: val1|val2|val3 (escaped)
 * - raw: val1,val2 (unescaped, raw text spliced directly — explicit opt-in)
 */
function formatVariableValue(
  value: string | string[],
  format?: string,
  includeAll?: boolean,
  allValue: string = '*',
  dialect?: string,
  mode?: WidgetQueryMode
): string {
  let valArray: string[] = Array.isArray(value)
    ? value.map(v => String(v ?? ''))
    : [String(value ?? '')];

  if (includeAll && valArray.includes('$__all')) {
    if (allValue && allValue !== '*') {
      return allValue;
    }
    valArray = valArray.filter(v => v !== '$__all');
    if (valArray.length === 0) {
      return '*';
    }
  }

  const fmt = (format || '').toLowerCase();
  const quotesAsJson = mode === 'esql' || mode === 'dsl';
  const escapeFn = (v: string) =>
    quotesAsJson ? escapeEsqlString(v) : escapeSqlString(v, dialect);
  const quoteFn = (v: string) =>
    quotesAsJson ? `"${escapeEsqlString(v)}"` : `'${escapeSqlString(v, dialect)}'`;

  switch (fmt) {
    case 'csv':
      return valArray.map(escapeFn).join(',');
    case 'sqlquote':
      return valArray.map(quoteFn).join(', ');
    case 'regex':
      return `(${valArray
        .map(v => {
          const rx = v.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
          return escapeFn(rx);
        })
        .join('|')})`;
    case 'pipe':
      return valArray.map(escapeFn).join('|');
    case 'raw':
      return valArray.join(',');
    default:
      if (Array.isArray(value) && value.length > 1) {
        return valArray.map(quoteFn).join(', ');
      }
      return valArray.map(escapeFn).join(',');
  }
}

/**
 * Replaces variables and numeric timestamps with opaque placeholders to prevent re-expansion.
 */
function substituteVariables(
  sql: string,
  variables: DashboardVariable[],
  fromDate: Date,
  toDate: Date,
  dialect?: string,
  mode?: WidgetQueryMode
): { sql: string; placeholders: Map<string, string> } {
  let expanded = sql;
  const placeholders = new Map<string, string>();
  let placeholderCounter = 0;

  // 1. Replace raw $__from and $__to numeric timestamps (millisecond epoch)
  expanded = expanded
    .replace(/(?:\$\{__from\}|\$__from\b)/g, String(fromDate.getTime()))
    .replace(/(?:\$\{__to\}|\$__to\b)/g, String(toDate.getTime()));

  // 2. Sort variables by name length descending so longer names win when one is a prefix of another
  const sortedVariables = [...variables].sort((a, b) => b.name.length - a.name.length);

  // 3. Replace custom template variables with opaque placeholders
  for (const v of sortedVariables) {
    const escapedName = v.name.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');

    // Pattern A: ${var_name:format} or ${var_name}
    const bracketRegex = new RegExp('\\$\\{' + escapedName + '(?:\\:([a-zA-Z0-9_]+))?\\}', 'g');
    expanded = expanded.replace(bracketRegex, (_, formatSpecifier) => {
      const val = formatVariableValue(
        v.value,
        formatSpecifier,
        v.includeAll,
        v.allValue,
        dialect,
        mode
      );
      const token = `\u0000V${placeholderCounter++}\u0000`;
      placeholders.set(token, val);
      return token;
    });

    // Pattern B: $var_name (plain dollar prefix)
    // Not preceded by a word character or `$` (Oracle `v$session`, `$tag$` dollar quoting), not
    // followed by one: only a bare `$name` is a variable.
    const plainRegex = new RegExp('(?<![\\w$])\\$' + escapedName + '(?![\\w$])', 'g');
    expanded = expanded.replace(plainRegex, () => {
      const val = formatVariableValue(v.value, undefined, v.includeAll, v.allValue, dialect, mode);
      const token = `\u0000V${placeholderCounter++}\u0000`;
      placeholders.set(token, val);
      return token;
    });
  }

  return { sql: expanded, placeholders };
}

/**
 * Restores opaque variable placeholders in a single pass without re-scanning replaced text.
 */
function restorePlaceholders(sql: string, placeholders: Map<string, string>): string {
  if (placeholders.size === 0) return sql;
  // eslint-disable-next-line no-control-regex -- placeholder tokens use NUL boundaries
  return sql.replace(/\u0000V\d+\u0000/g, match => placeholders.get(match) ?? match);
}

/**
 * Replaces $__from and $__to global variable macros with numeric millisecond Unix epoch values.
 * Replaces custom ${variable_name} or $variable_name variables with formatted values.
 * Supports `${var_name:format_specifier}` syntax (e.g. `${status:sqlquote}`).
 */
export function expandVariables(
  sql: string,
  variables: DashboardVariable[],
  fromDate: Date,
  toDate: Date,
  dialect?: string,
  mode?: WidgetQueryMode
): string {
  const { sql: withPlaceholders, placeholders } = substituteVariables(
    sql,
    variables,
    fromDate,
    toDate,
    dialect,
    mode
  );
  return restorePlaceholders(withPlaceholders, placeholders);
}

/**
 * Expands $__timeGroup(column, interval, fill) macro.
 * MySQL: FROM_UNIXTIME(UNIX_TIMESTAMP(column) DIV seconds * seconds)
 * PostgreSQL: to_timestamp(floor(extract(epoch from column) / seconds) * seconds)
 * SQLite: datetime((strftime('%s', column) / seconds) * seconds, 'unixepoch')
 */
export function expandTimeGroupMacro(
  sql: string,
  dialect: string,
  placeholders?: Map<string, string>
): string {
  const regex = /\$__timeGroup\(([^,)]+),\s*['"]?([^,'")]+)['"]?(?:,\s*[^)]*)?\)/g;
  const timeGroupExpr = getSqlSyntaxCapabilities(dialect).timeGroupExpr;

  return sql.replace(regex, (_, column, intervalStr) => {
    let resolvedInterval = intervalStr.trim();
    let resolvedColumn = column.trim();
    if (placeholders) {
      resolvedInterval = restorePlaceholders(resolvedInterval, placeholders);
      resolvedColumn = restorePlaceholders(resolvedColumn, placeholders);
    }
    const seconds = parseIntervalToSeconds(resolvedInterval);
    return timeGroupExpr(resolvedColumn, seconds);
  });
}

/** The time macros in the dialect's own words, for a language in which a quoted time is only a text. */
function expandOwnTimeMacros(
  query: string,
  from: Date,
  to: Date,
  { literal, range }: NonNullable<ReturnType<typeof getSqlSyntaxCapabilities>['timeMacros']>
): string {
  return query
    .replace(/\$__timeFrom\(\)|\$\{__timeFrom\(\)\}/g, () => literal(from))
    .replace(/\$__timeTo\(\)|\$\{__timeTo\(\)\}/g, () => literal(to))
    .replace(
      /\$\{__timeFilter\(([^)]+)\)\}|\$__timeFilter\(([^)]+)\)/g,
      (_, braced?: string, bare?: string) => range((braced ?? bare ?? '').trim(), from, to)
    );
}

/**
 * Full query compiler for dashboard widgets.
 * Combines variable resolution, time substitution, time filter macro, and dialect grouping.
 */
export function expandQuery(
  sql: string,
  variables: DashboardVariable[],
  fromDate: Date,
  toDate: Date,
  dialect: string,
  timezone?: string,
  mode?: WidgetQueryMode
): string {
  // 1. Resolve custom and global variables to placeholders
  const { sql: withPlaceholders, placeholders } = substituteVariables(
    sql,
    variables,
    fromDate,
    toDate,
    dialect,
    mode
  );
  let expanded = withPlaceholders;

  const isOtherLanguage = mode === 'esql' || mode === 'dsl';
  const timeMacros = isOtherLanguage ? undefined : getSqlSyntaxCapabilities(dialect).timeMacros;
  if (timeMacros) {
    expanded = expandOwnTimeMacros(expanded, fromDate, toDate, timeMacros);
    return restorePlaceholders(expanded, placeholders);
  }

  // 2. Resolve $__timeFrom() and $__timeTo() date strings
  expanded = replaceTimeVariables(expanded, fromDate, toDate, timezone, mode);

  // 3. Resolve ${__timeFilter(col)} macro
  expanded = expandTimeFilterMacro(expanded, fromDate, toDate, timezone, mode);

  // 4. Translate $__timeGroup macro to dialect SQL (only in SQL)
  if (!isOtherLanguage) {
    expanded = expandTimeGroupMacro(expanded, dialect, placeholders);
  }

  // 5. Restore variable placeholders after all macro passes
  return restorePlaceholders(expanded, placeholders);
}

/**
 * Helper to check if a string is a valid formatted date string, avoiding false positives on strings like 'country-12'
 */
function isDateString(val: string): boolean {
  if (typeof val !== 'string') return false;
  if (!val.includes('-') && !val.includes('/')) return false;

  const clean = val.toLowerCase().replace(/[\d\s-/:.,tz+]/g, '');
  if (clean.length > 0) {
    const validTerms =
      /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|gmt|utc|am|pm|est|pst|cst|mst|cet|ist)$/;
    const words = val.toLowerCase().match(/[a-z]+/g) || [];
    for (const word of words) {
      if (!validTerms.test(word) && word !== 't' && word !== 'z') {
        return false;
      }
    }
  }

  return !isNaN(Date.parse(val));
}

/**
 * Automatically detects the best chart widget type based on query result rows and fields structure.
 */
export function detectWidgetType(output: DashboardWidgetOutput | null): DashboardWidgetType {
  if (
    !output ||
    !output.rows ||
    output.rows.length === 0 ||
    !output.fields ||
    output.fields.length === 0
  ) {
    return 'table';
  }

  const rows = output.rows;
  const fields = output.fields;
  const fieldNames = fields.map(f => f.name.toLowerCase());

  // 1. Stat Card (1 row, 1 column)
  if (rows.length === 1 && fields.length === 1) {
    return 'stat';
  }

  // 2. Logs
  const hasLogMsg = fieldNames.some(
    n => n.includes('message') || n.includes('log') || n.includes('body')
  );
  const hasTime = fieldNames.some(
    n => n.includes('time') || n.includes('date') || n.includes('epoch') || n === 'at'
  );
  if (hasLogMsg && hasTime) {
    return 'logs';
  }

  // Classify column types: temporal, numeric, categorical
  const colTypes: Record<string, 'temporal' | 'numeric' | 'categorical'> = {};
  for (const field of fields) {
    const name = field.name;
    const nameLower = name.toLowerCase();

    if (
      nameLower.includes('time') ||
      nameLower.includes('date') ||
      nameLower.includes('epoch') ||
      nameLower === 'at'
    ) {
      colTypes[name] = 'temporal';
      continue;
    }

    let isNumeric = true;
    let isDate = false;
    let nonNullCount = 0;

    for (const row of rows) {
      const val = row[name];
      if (val === null || val === undefined) continue;
      nonNullCount++;

      const num = Number(val);
      if (isNaN(num)) {
        isNumeric = false;
      }

      if (typeof val === 'string' && isDateString(val)) {
        isDate = true;
      }
    }

    if (nonNullCount === 0) {
      colTypes[name] = 'categorical';
    } else if (isDate) {
      colTypes[name] = 'temporal';
    } else if (isNumeric) {
      colTypes[name] = 'numeric';
    } else {
      colTypes[name] = 'categorical';
    }
  }

  const temporalCols = Object.keys(colTypes).filter(k => colTypes[k] === 'temporal');
  const numericCols = Object.keys(colTypes).filter(k => colTypes[k] === 'numeric');
  const categoricalCols = Object.keys(colTypes).filter(k => colTypes[k] === 'categorical');

  // 3. Time Series
  if (temporalCols.length > 0 && numericCols.length > 0) {
    return 'timeseries';
  }

  // 4. State Timeline
  if (temporalCols.length > 0 && categoricalCols.length > 0) {
    return 'statetimeline';
  }

  // 5. XY Chart (Scatter)
  if (numericCols.length >= 2 && rows.length > 5) {
    return 'xy';
  }

  // 6. Pie Chart vs Bar Chart (categorical aggregates)
  if (categoricalCols.length > 0 && numericCols.length === 1) {
    const uniqueVals = new Set(rows.map(r => String(r[categoricalCols[0]] || '')));
    if (uniqueVals.size <= 7 && uniqueVals.size > 1) {
      return 'pie';
    }
    return 'bar';
  }

  return 'table';
}

// ── Value Formatting & Unit Formatting ─────────────────────────

export function formatValue(val: number, unit?: string, decimals: number = 2): string {
  if (val === null || val === undefined || isNaN(val)) return '-';

  const u = (unit || 'none').toLowerCase();
  const precision = Math.max(0, decimals);

  switch (u) {
    case 'percent':
    case '%':
      return `${val.toFixed(precision)}%`;

    case 'currency':
    case 'usd':
    case '$':
      return `$${val.toLocaleString(undefined, { minimumFractionDigits: precision, maximumFractionDigits: precision })}`;

    case 'eur':
    case '€':
      return `€${val.toLocaleString(undefined, { minimumFractionDigits: precision, maximumFractionDigits: precision })}`;

    case 'bytes':
    case 'decbytes': {
      if (Math.abs(val) === 0) return '0 B';
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
      const i = Math.floor(Math.log(Math.abs(val)) / Math.log(k));
      const scaled = val / Math.pow(k, i);
      return `${scaled.toFixed(precision)} ${sizes[i] || 'B'}`;
    }

    case 'ms':
    case 'milliseconds': {
      if (Math.abs(val) >= 60000) return `${(val / 60000).toFixed(precision)} min`;
      if (Math.abs(val) >= 1000) return `${(val / 1000).toFixed(precision)} s`;
      return `${val.toFixed(precision)} ms`;
    }

    case 's':
    case 'seconds': {
      if (Math.abs(val) >= 3600) return `${(val / 3600).toFixed(precision)} h`;
      if (Math.abs(val) >= 60) return `${(val / 60).toFixed(precision)} min`;
      return `${val.toFixed(precision)} s`;
    }

    case 'ops':
    case 'req/s':
      return `${val.toFixed(precision)} ops/s`;

    case 'short':
    default: {
      if (Math.abs(val) >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(precision)}B`;
      if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(precision)}M`;
      if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(precision)}K`;
      return Number.isInteger(val) ? String(val) : val.toFixed(precision);
    }
  }
}

// ── Threshold Color Mapping ─────────────────────────────────────

export function getThresholdColor(
  val: number,
  thresholds?: {
    mode?: 'absolute' | 'percentage';
    steps?: { value: number | null; color: string }[];
  },
  maxVal: number = 100
): string {
  if (!thresholds || !thresholds.steps || thresholds.steps.length === 0) {
    return 'var(--color-accent)';
  }

  const mode = thresholds.mode || 'absolute';
  const evalValue = mode === 'percentage' ? (val / (maxVal || 1)) * 100 : val;

  // Sort steps ascending by threshold value (null baseline value treated as -Infinity)
  const sorted = [...thresholds.steps].sort((a, b) => {
    const vA = a.value === null ? -Infinity : a.value;
    const vB = b.value === null ? -Infinity : b.value;
    return vA - vB;
  });

  let activeColor = sorted[0]?.color || 'var(--color-accent)';

  for (const step of sorted) {
    const stepVal = step.value === null ? -Infinity : step.value;
    if (evalValue >= stepVal) {
      activeColor = step.color;
    }
  }

  return activeColor;
}

// ── Legend Calculations ────────────────────────────────────────

export function calculateLegendStats(rows: Record<string, unknown>[], colName: string) {
  let count = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  let last: number | null = null;

  for (const row of rows) {
    const rawVal = row[colName];
    if (rawVal === null || rawVal === undefined) continue;

    const num = Number(rawVal);
    if (isNaN(num)) continue;

    count++;
    sum += num;
    if (num < min) min = num;
    if (num > max) max = num;
    last = num;
  }

  const avg = count > 0 ? sum / count : 0;
  if (min === Infinity) min = 0;
  if (max === -Infinity) max = 0;

  return { avg, min, max, sum, last: last ?? 0, count };
}

// ── Safe Arithmetic Expression Evaluator (for calculateField) ───
//
// Deliberately minimal: `+ - * / ( )`, numeric literals, and identifiers
// resolved against the current row's own fields. No eval()/Function(), no
// string/logical operators — expressions are user-authored text, so this
// stays a pure numeric evaluator rather than a general-purpose one.

type ExprToken =
  | { kind: 'num'; value: number }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '(' | ')' };

function tokenizeExpression(expr: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch as '+' | '-' | '*' | '/' | '(' | ')' });
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[0-9.]/.test(expr[j])) j++;
      const num = Number(expr.slice(i, j));
      if (isNaN(num)) throw new Error(`Invalid number: ${expr.slice(i, j)}`);
      tokens.push({ kind: 'num', value: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[a-zA-Z0-9_]/.test(expr[j])) j++;
      tokens.push({ kind: 'ident', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error(`Unexpected character in expression: ${ch}`);
  }
  return tokens;
}

/** Evaluate a restricted arithmetic expression against one row. Returns `null` on any parse/eval failure. */
export function evaluateArithmeticExpression(
  expr: string,
  row: Record<string, unknown>
): number | null {
  try {
    const tokens = tokenizeExpression(expr);
    let pos = 0;
    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    const parseFactor = (): number => {
      const tok = peek();
      if (!tok) throw new Error('Unexpected end of expression');

      if (tok.kind === 'op' && tok.value === '-') {
        consume();
        return -parseFactor();
      }
      if (tok.kind === 'op' && tok.value === '(') {
        consume();
        const val = parseExpr();
        const closing = consume();
        if (!closing || closing.kind !== 'op' || closing.value !== ')') {
          throw new Error('Expected closing parenthesis');
        }
        return val;
      }
      if (tok.kind === 'num') {
        consume();
        return tok.value;
      }
      if (tok.kind === 'ident') {
        consume();
        const raw = row[tok.value];
        const num = Number(raw);
        if (raw === null || raw === undefined || isNaN(num)) {
          throw new Error(`Field "${tok.value}" is not numeric`);
        }
        return num;
      }
      throw new Error('Unexpected token in expression');
    };

    const parseTerm = (): number => {
      let val = parseFactor();
      while (peek()?.kind === 'op' && (peek().value === '*' || peek().value === '/')) {
        const op = consume() as { kind: 'op'; value: '*' | '/' };
        val = op.value === '*' ? val * parseFactor() : val / parseFactor();
      }
      return val;
    };

    const parseExpr = (): number => {
      let val = parseTerm();
      while (peek()?.kind === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume() as { kind: 'op'; value: '+' | '-' };
        val = op.value === '+' ? val + parseTerm() : val - parseTerm();
      }
      return val;
    };

    const result = parseExpr();
    if (pos !== tokens.length) throw new Error('Unexpected trailing tokens in expression');
    return isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

// ── Data Transformations Engine ────────────────────────────────

export function applyTransformations(
  output: DashboardWidgetOutput | null,
  transformations?: { id: string; options: Record<string, unknown> }[]
): DashboardWidgetOutput | null {
  if (!output || !transformations || transformations.length === 0) {
    return output;
  }

  let rows = [...output.rows];
  let fields = [...output.fields];

  for (const transform of transformations) {
    switch (transform.id) {
      case 'renameFields': {
        const renameMap = (transform.options.renameMap as Record<string, string>) || {};
        if (Object.keys(renameMap).length === 0) break;

        fields = fields.map(f => ({
          ...f,
          name: renameMap[f.name] || f.name
        }));

        rows = rows.map(r => {
          const newRow: Record<string, unknown> = {};
          for (const key of Object.keys(r)) {
            const newKey = renameMap[key] || key;
            newRow[newKey] = r[key];
          }
          return newRow;
        });
        break;
      }

      case 'filterByValue': {
        const col = String(transform.options.column || '');
        const op = String(transform.options.operator || 'equals');
        const targetVal = String(transform.options.value || '');

        if (!col) break;

        rows = rows.filter(r => {
          const val = r[col];
          const valStr = val === null || val === undefined ? '' : String(val);

          if (op === 'equals') return valStr === targetVal;
          if (op === 'notEquals') return valStr !== targetVal;
          if (op === 'contains') return valStr.includes(targetVal);
          if (op === 'greaterThan') return Number(val) > Number(targetVal);
          if (op === 'lessThan') return Number(val) < Number(targetVal);
          if (op === 'isNotNull') return val !== null && val !== undefined && valStr !== '';
          return true;
        });
        break;
      }

      case 'groupByAggregate': {
        const groupCols = (transform.options.groupByColumns as string[]) || [];
        const aggCol = String(transform.options.aggregateColumn || '');
        const aggFunc = String(transform.options.aggregateFunction || 'sum');

        if (groupCols.length === 0 || !aggCol) break;

        const groups = new Map<
          string,
          { keyRow: Record<string, unknown>; values: number[]; count: number }
        >();

        for (const r of rows) {
          const groupKey = groupCols.map(c => String(r[c] ?? '')).join('::');
          let group = groups.get(groupKey);
          if (!group) {
            const keyRow: Record<string, unknown> = {};
            for (const c of groupCols) keyRow[c] = r[c];
            group = { keyRow, values: [], count: 0 };
            groups.set(groupKey, group);
          }
          const rawVal = r[aggCol];
          if (rawVal !== null && rawVal !== undefined) {
            group.count++;
            const num = Number(rawVal);
            if (!isNaN(num)) {
              group.values.push(num);
            }
          }
        }

        const newRows: Record<string, unknown>[] = [];
        const targetColName = `${aggCol}_${aggFunc}`;

        for (const { keyRow, values, count } of groups.values()) {
          let aggVal = 0;
          if (aggFunc === 'count') {
            aggVal = count;
          } else if (values.length > 0) {
            if (aggFunc === 'sum') {
              let sum = 0;
              for (let i = 0; i < values.length; i++) sum += values[i];
              aggVal = sum;
            } else if (aggFunc === 'avg') {
              let sum = 0;
              for (let i = 0; i < values.length; i++) sum += values[i];
              aggVal = sum / values.length;
            } else if (aggFunc === 'min') {
              let min = values[0];
              for (let i = 1; i < values.length; i++) {
                if (values[i] < min) min = values[i];
              }
              aggVal = min;
            } else if (aggFunc === 'max') {
              let max = values[0];
              for (let i = 1; i < values.length; i++) {
                if (values[i] > max) max = values[i];
              }
              aggVal = max;
            }
          }

          newRows.push({
            ...keyRow,
            [targetColName]: aggVal
          });
        }

        rows = newRows;
        fields = [
          ...fields.filter(f => groupCols.includes(f.name)),
          { name: targetColName, type: 'number', nullable: true }
        ];
        break;
      }

      case 'calculateField': {
        const newFieldName = String(transform.options.newFieldName || '').trim();
        const expression = String(transform.options.expression || '').trim();
        if (!newFieldName || !expression) break;

        rows = rows.map(r => ({
          ...r,
          [newFieldName]: evaluateArithmeticExpression(expression, r)
        }));
        fields = [
          ...fields.filter(f => f.name !== newFieldName),
          { name: newFieldName, type: 'number', nullable: true }
        ];
        break;
      }
    }
  }

  return {
    ...output,
    rows,
    fields
  };
}
