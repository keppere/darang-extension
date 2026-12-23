// ──────────────────────────────────────────────
// Numbers on the SSH Monitor, written the way `free -h` / `df -h` do.
// ──────────────────────────────────────────────

const UNITS = ['B', 'K', 'M', 'G', 'T', 'P'];

function scale(bytes: number): { value: number; unit: number } {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return { value, unit };
}

/** 518_000_000 → "494M"; one decimal below 10 ("9.6G"), like `df -h`. */
export function shortBytes(bytes: number): string {
  const { value, unit } = scale(bytes);
  if (unit === 0) return `${Math.round(value)}B`;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}${UNITS[unit]}`;
}

/** 825_000_000_000 → "768.3 GB". */
export function longBytes(bytes: number): string {
  const { value, unit } = scale(bytes);
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${UNITS[unit]}B`;
}

/** 1843 → "1.8 KB/s". */
export const rate = (bytesPerSecond: number): string => `${longBytes(bytesPerSecond)}/s`;

/** 74_476_800 s → "862 days"; shorter spans in hours and minutes. */
export function uptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  if (days >= 2) return `${days} days`;
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  if (hours > 0) return `${hours} h ${minutes} m`;
  return `${minutes} m`;
}

export const percent = (value: number): string => `${value.toFixed(1)}%`;

/** How a usage figure reads: fine, getting high, or near full. */
export function level(value: number): 'ok' | 'high' | 'critical' {
  return value >= 90 ? 'critical' : value >= 70 ? 'high' : 'ok';
}
