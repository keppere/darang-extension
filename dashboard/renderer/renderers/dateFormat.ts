// ── Date-aware axis label formatting ──────────────────────────────────────
// Category-axis chart data comes straight from SQL result rows. When a column
// holds a Date (or a date-like string), stringifying it with plain String()
// produces JS's native Date.toString() — e.g. "Thu Jul 09 2026 09:10:03
// GMT+0700 (Indochina Time)" — which is unreadable as an axis tick. This
// formats date-like values sensibly instead, while leaving genuine text
// categories (e.g. "USA", "active") untouched.

const DATE_STRING_RE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?/;

/** A day, a month or a year alone: `Date.parse` takes these as UTC, which is the day before in the Americas. */
const LOCAL_DAY_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

/**
 * The instant of a value on a time axis, in milliseconds, or null when it is none. A database writes a timestamp in its own
 * way (PostgreSQL: `2026-12-30 01:23:13.294781+00`), which the time axis of ECharts does not read: give it this number.
 */
export function toInstant(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.getTime();
  if (typeof val !== 'string') return null;
  const text = val.trim();
  const day = LOCAL_DAY_RE.exec(text);
  if (day) {
    const [year, month, date] = [Number(day[1]), Number(day[2] ?? 1) - 1, Number(day[3] ?? 1)];
    const local = new Date(year, month, date);
    // `new Date` makes the 2nd of March of the 30th of February.
    return local.getMonth() === month && local.getDate() === date ? local.getTime() : null;
  }
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(text)) return null;
  const instant = Date.parse(text);
  return Number.isNaN(instant) ? null : instant;
}

/** True if `val` is a Date instance or a string that looks like a real date/datetime, not just a word that happens to parse. */
export function isDateLikeValue(val: unknown): val is Date | string {
  if (typeof val === 'string' && !DATE_STRING_RE.test(val.trim())) return false;
  return typeof val !== 'number' && toInstant(val) !== null;
}

function toDate(val: Date | string): Date | null {
  const instant = toInstant(val);
  return instant === null ? null : new Date(instant);
}

/** A long category, cut in the middle for the axis: 100 characters leave no room for the chart, and names often differ at the end. */
export function shortenLabel(label: string, max = 24): string {
  const characters = Array.from(label);
  if (characters.length <= max) return label;
  const end = Math.floor((max - 1) / 2);
  return `${characters.slice(0, max - 1 - end).join('')}…${characters.slice(-end).join('')}`;
}

export type AxisDateFormat = 'auto' | 'date' | 'time' | 'datetime' | 'iso';

/** Format a date-like axis value per the requested preset, falling back to a compact default. */
export function formatDateAxisLabel(val: Date | string, format: AxisDateFormat = 'auto'): string {
  const d = toDate(val);
  if (!d) return String(val);

  switch (format) {
    case 'date':
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    case 'time':
      return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    case 'datetime':
      return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
    case 'iso':
      return d.toISOString();
    case 'auto':
    default:
      // Compact default: date + time, no seconds/timezone verbosity.
      return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  }
}

/** Format a raw axis category value: date-formatted if date-like, else plain String(). */
export function formatAxisCategoryValue(val: unknown, format: AxisDateFormat = 'auto'): string {
  if (val === undefined || val === null) return '';
  if (isDateLikeValue(val)) return formatDateAxisLabel(val, format);
  return String(val);
}
