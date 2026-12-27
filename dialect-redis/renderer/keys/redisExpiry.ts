// ──────────────────────────────────────────────
// A key's expiry as it is typed: `30m`, `2h`, `1d 12h`, plain digits for seconds, nothing for none.
// ──────────────────────────────────────────────

import { isRedisTtlMs } from '@ext/dialect-redis/shared/redisEdits';

const UNITS = [
  ['d', 86_400],
  ['h', 3600],
  ['m', 60],
  ['s', 1]
] as const;
const SECONDS_IN: Readonly<Record<string, number>> = Object.fromEntries(UNITS);

/** `PTTL` as text for the field: empty without an expiry. */
export function expiryText(ttlMs: string): string {
  const ms = Number(ttlMs);
  if (ms < 0) return '';
  // Rounded up, so that a key about to go does not read as `0s`.
  let seconds = Math.max(1, Math.ceil(ms / 1000));
  const parts: string[] = [];
  for (const [unit, size] of UNITS) {
    const amount = Math.floor(seconds / size);
    if (amount > 0) parts.push(`${amount}${unit}`);
    seconds %= size;
  }
  return parts.join(' ');
}

/** Milliseconds, null for no expiry, or undefined when it is not a time. */
export function parseExpiry(text: string): string | null | undefined {
  const typed = text.trim().toLowerCase();
  if (typed === '') return null;
  let seconds = 0;
  if (/^\d+$/.test(typed)) seconds = Number(typed);
  else if (/^(?:\d+\s*[dhms]\s*)+$/.test(typed)) {
    for (const [, amount, unit] of typed.matchAll(/(\d+)\s*([dhms])/g)) {
      seconds += Number(amount) * SECONDS_IN[unit];
    }
  } else return undefined;
  const ms = String(seconds * 1000);
  return isRedisTtlMs(ms) ? ms : undefined;
}
