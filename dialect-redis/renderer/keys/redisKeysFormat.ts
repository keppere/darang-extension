// ──────────────────────────────────────────────
// Pure formatting and decoding helpers for the Redis key browser (R3).
// Browser-safe only (no Node `Buffer`).
// ──────────────────────────────────────────────

import type { RedisValuePage } from '@ext/dialect-redis/shared/redisKeys';

const GLOB_CHARS = /[*?[\]\\]/;

/**
 * Turns user filter text into a SCAN `MATCH` pattern: empty yields `undefined` (all keys), a plain word without glob
 * characters becomes `*word*`, and a pattern that already contains glob characters is sent as entered.
 */
export function normalizeRedisMatchPattern(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  return GLOB_CHARS.test(trimmed) ? trimmed : `*${trimmed}*`;
}

/** Formats `PTTL` milliseconds as a human duration (`-1` → no expiry, `-2` → missing). */
export function formatRedisTtl(ttlMs: string): string {
  if (ttlMs === '-1') return 'no expiry';
  if (ttlMs === '-2') return 'missing';
  const parsed = Number(ttlMs);
  if (!Number.isFinite(parsed) || parsed < 0) return ttlMs;
  if (parsed < 1000) return `${Math.round(parsed)} ms`;
  const totalSeconds = Math.floor(parsed / 1000);
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours === 0 ? `${days}d` : `${days}d ${remHours}h`;
}

/** Formats a byte count string (`MEMORY USAGE`, `STRLEN`) or returns `n/a` when null. */
export function formatRedisByteSize(bytes: string | null): string {
  if (bytes === null) return 'n/a';
  const parsed = Number(bytes);
  if (!Number.isFinite(parsed) || parsed < 0) return bytes;
  if (parsed < 1024) return `${parsed} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = parsed / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unitIndex]}`;
}

/** Decodes canonical base64 bytes into a `Uint8Array` using `atob` (browser-safe). */
export function decodeBase64Bytes(base64: string): Uint8Array {
  if (base64 === '') return new Uint8Array(0);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Formats raw bytes as a classic 16-byte-per-line hex dump with offset and ASCII column. */
export function formatRedisHexDump(bytes: Uint8Array, maxBytes = 65_536): string {
  if (bytes.length === 0) return '(empty)';
  const limit = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let offset = 0; offset < limit; offset += 16) {
    const addr = offset.toString(16).padStart(8, '0');
    const hexParts: string[] = [];
    let ascii = '';
    for (let i = 0; i < 16; i++) {
      if (i === 8) hexParts.push('');
      if (offset + i < limit) {
        const byte = bytes[offset + i];
        hexParts.push(byte.toString(16).padStart(2, '0'));
        ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.';
      } else {
        hexParts.push('  ');
        ascii += ' ';
      }
    }
    lines.push(`${addr}  ${hexParts.join(' ')}  |${ascii}|`);
  }
  if (bytes.length > limit) {
    lines.push(`… (${(bytes.length - limit).toLocaleString()} more bytes omitted from hex view)`);
  }
  return lines.join('\n');
}

/** Returns pretty-printed JSON when `text` parses as JSON, or `null` otherwise. */
export function tryPrettyJson(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
}

/** Number of entries currently loaded in a value page. */
export function countLoadedValueEntries(page: RedisValuePage): number {
  switch (page.type) {
    case 'hash':
      return page.entries.length;
    case 'list':
      return page.items.length;
    case 'set':
    case 'zset':
      return page.members.length;
    case 'stream':
      return page.entries.length;
    case 'string':
    case 'missing':
    case 'other':
      return 0;
  }
}

/** Next cursor of a paged value, or null when no further page exists. */
export function valuePageNextCursor(page: RedisValuePage): string | null {
  switch (page.type) {
    case 'hash':
    case 'list':
    case 'set':
    case 'zset':
    case 'stream':
      return page.nextCursor;
    case 'string':
    case 'missing':
    case 'other':
      return null;
  }
}

/** Merges a newly fetched page into the existing value page (same type), keeping entries in order. */
export function mergeRedisValuePage(
  prev: RedisValuePage | null,
  next: RedisValuePage
): RedisValuePage {
  if (!prev || prev.type !== next.type) return next;
  switch (next.type) {
    case 'hash':
      return prev.type === 'hash' ? { ...next, entries: [...prev.entries, ...next.entries] } : next;
    case 'list':
      return prev.type === 'list' ? { ...next, items: [...prev.items, ...next.items] } : next;
    case 'set':
      return prev.type === 'set' ? { ...next, members: [...prev.members, ...next.members] } : next;
    case 'zset':
      return prev.type === 'zset' ? { ...next, members: [...prev.members, ...next.members] } : next;
    case 'stream':
      return prev.type === 'stream'
        ? { ...next, entries: [...prev.entries, ...next.entries] }
        : next;
    case 'string':
    case 'missing':
    case 'other':
      return next;
  }
}
