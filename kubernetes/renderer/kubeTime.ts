import { useGridZonePreference } from '@host/renderer/gridDisplay';
import {
  formatInstant,
  hasOffset,
  instantSortKey,
  resolveZone,
  zoneOffsetLabel
} from '@host/renderer/time';

/**
 * Formats an instant from the Kubernetes API into `YYYY-MM-DD HH:mm:ss` in `zone`.
 * When `value` is a string with an offset, it converts to `zone` and drops fractional seconds.
 * For any other value, returns it unchanged as text (`String(value)`), or `''` for null/undefined.
 */
export function formatKubeTime(value: unknown, zone?: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' && hasOffset(value)) {
    const targetZone = resolveZone(zone ?? 'system');
    const formatted = formatInstant(value, targetZone);
    if (formatted) {
      return formatted.replace(/\.\d+$/, '');
    }
  }
  return String(value);
}

/**
 * Tooltip text for an instant: the original text plus the zone and offset,
 * e.g. `2026-10-31T14:25:17Z · shown in Asia/Ho_Chi_Minh (UTC+07:00)`.
 */
export function kubeTimeTitle(value: string, zone?: string): string {
  if (!value || typeof value !== 'string' || !hasOffset(value)) {
    return value ?? '';
  }
  const resolved = resolveZone(zone ?? 'system');
  const sortKey = instantSortKey(value);
  const offsetLabel = zoneOffsetLabel(resolved, sortKey ?? undefined);
  return `${value} · shown in ${resolved} (${offsetLabel})`;
}

/**
 * Returns the currently configured timezone for Kubernetes views, derived from
 * the user's temporalZone setting in the grids' display preferences.
 */
export function useKubeZone(): string {
  return resolveZone(useGridZonePreference());
}
