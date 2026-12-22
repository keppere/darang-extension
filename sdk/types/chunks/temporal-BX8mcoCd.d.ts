/** `'system'` follows the OS zone; anything else is an IANA name (`Asia/Ho_Chi_Minh`), `UTC` or a fixed offset (`+05:30`). */
type ZonePref = 'system' | (string & {});
type EpochUnit = 's' | 'ms' | 'us';
declare function resolveZone(pref: ZonePref | undefined | null): string;
/** `UTC+07:00`, the offset the zone has at `atMs`. */
declare function zoneOffsetLabel(zone: string, atMs?: number): string;
/** True when the text carries an explicit offset (`Z`, `+07:00`). */
declare function hasOffset(value: string): boolean;
/**
 * An instant (a `Date`, or text with an offset) as `YYYY-MM-DD HH:mm:ss[.fraction]` in `zone`.
 * Returns null when the value is not a recognisable instant or the zone is invalid.
 */
declare function formatInstant(value: Date | string, zone: string): string | null;
/**
 * A number that orders instants chronologically, or null when the value is not an instant.
 * Text with different offsets or fraction lengths does not sort correctly as a string.
 */
declare function instantSortKey(value: unknown): number | null;

export { formatInstant as f, hasOffset as h, instantSortKey as i, resolveZone as r, zoneOffsetLabel as z };
export type { EpochUnit as E, ZonePref as Z };
