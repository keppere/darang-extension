export const MIN_REFRESH_MS = 5_000;

/**
 * 'off' | '5s' | '10s' | '30s' | '1m' | '5m' | '1h' | '2h' | '90s' ... -> ms, clamped to MIN_REFRESH_MS.
 * Returns null for 'off', empty, undefined, zero, negative or unparsable values.
 */
export function parseRefreshIntervalMs(value: string | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'off') return null;

  const match = trimmed.match(/^([+-]?\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/);
  if (!match) return null;

  const num = parseFloat(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;

  const unit = match[2];
  let ms: number;
  switch (unit) {
    case 'ms':
      ms = num;
      break;
    case 's':
      ms = num * 1_000;
      break;
    case 'm':
      ms = num * 60_000;
      break;
    case 'h':
      ms = num * 3_600_000;
      break;
    case 'd':
      ms = num * 86_400_000;
      break;
    default:
      return null;
  }

  return Math.max(MIN_REFRESH_MS, Math.round(ms));
}

/**
 * Spread timers so widgets do not all fire together: ms * (1 + (random() * 2 - 1) * ratio), default ratio 0.1,
 * never below MIN_REFRESH_MS. `random` is injectable for tests.
 */
export function withJitter(ms: number, random: () => number = Math.random, ratio = 0.1): number {
  const jittered = ms * (1 + (random() * 2 - 1) * ratio);
  return Math.max(MIN_REFRESH_MS, Math.round(jittered));
}

/**
 * Whether a widget with interval `ms` that last finished at `lastRunAt` is due at `now`.
 */
export function isStale(lastRunAt: number | undefined, ms: number, now: number): boolean {
  if (lastRunAt === undefined) return true;
  return now - lastRunAt >= ms;
}
