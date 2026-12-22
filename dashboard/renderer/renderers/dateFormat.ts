// ── Date-aware axis label formatting ──────────────────────────────────────
// Category-axis chart data comes straight from SQL result rows. When a column
// holds a Date (or a date-like string), stringifying it with plain String()
// produces JS's native Date.toString() — e.g. "Thu Jul 09 2026 09:10:03
// GMT+0700 (Indochina Time)" — which is unreadable as an axis tick. This
// formats date-like values sensibly instead, while leaving genuine text
// categories (e.g. "USA", "active") untouched.

const DATE_STRING_RE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?/;

/** True if `val` is a Date instance or a string that looks like a real date/datetime, not just a word that happens to parse. */
export function isDateLikeValue(val: unknown): val is Date | string {
  if (val instanceof Date) return !isNaN(val.getTime());
  if (typeof val === 'string') {
    return DATE_STRING_RE.test(val.trim()) && !isNaN(Date.parse(val));
  }
  return false;
}

function toDate(val: Date | string): Date | null {
  const d = val instanceof Date ? val : new Date(val);
  return isNaN(d.getTime()) ? null : d;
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
