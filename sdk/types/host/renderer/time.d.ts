export { f as formatInstant, h as hasOffset, i as instantSortKey, r as resolveZone, z as zoneOffsetLabel } from '../../chunks/temporal-BX8mcoCd.js';

/**
 * How long ago something was read, coarsely.
 *
 * Used wherever indexed data is shown — the age is what stops a snapshot
 * reading as live, and the precision never matters at that job.
 */
declare function timeAgo(at: number, now?: number): string;

export { timeAgo };
