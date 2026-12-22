// ──────────────────────────────────────────────
// What the editors type, turned into the base64 bytes the write ops take (R4). Text is UTF-8; hex is pairs of hex
// digits with any spacing; a TTL is typed in seconds.
// ──────────────────────────────────────────────

import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { isRedisTtlMs } from '@ext/dialect-redis/shared/redisEdits';
import { decodeBase64Bytes } from './redisKeysFormat';

export type RedisBytesInputMode = 'text' | 'hex';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function textToBase64(text: string): string {
  return toBase64(new TextEncoder().encode(text));
}

/** Hex digits in pairs, with spaces or newlines anywhere between pairs; null when it is not that. */
export function hexToBase64(hex: string): string | null {
  const digits = hex.replace(/\s+/g, '');
  if (digits.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(digits)) return null;
  const bytes = new Uint8Array(digits.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  return toBase64(bytes);
}

export function base64ToHex(base64: string): string {
  return Array.from(decodeBase64Bytes(base64), b => b.toString(16).padStart(2, '0')).join(' ');
}

/** The input mode a value opens in: text when it is UTF-8, hex otherwise, so no byte is lost by editing it. */
export function inputModeFor(value: RedisBytes | undefined): RedisBytesInputMode {
  return value && !value.isUtf8 ? 'hex' : 'text';
}

/** A value as the editor shows it in `mode`. */
export function bytesToInput(value: RedisBytes | undefined, mode: RedisBytesInputMode): string {
  if (!value) return '';
  return mode === 'hex' ? base64ToHex(value.bytes) : value.display;
}

/** What was typed, as base64 bytes; null when hex input is not hex. */
export function inputToBase64(input: string, mode: RedisBytesInputMode): string | null {
  return mode === 'hex' ? hexToBase64(input) : textToBase64(input);
}

/** A TTL typed in whole seconds, as the ms the op takes; null when it is not 1 s to 100 years. */
export function ttlSecondsToMs(input: string): string | null {
  const trimmed = input.trim();
  if (!/^\d{1,13}$/.test(trimmed)) return null;
  const ms = String(Number(trimmed) * 1000);
  return isRedisTtlMs(ms) ? ms : null;
}

/** A PTTL in ms as whole seconds for the TTL field (rounded up, so a key about to expire still shows 1). */
export function ttlMsToSecondsInput(ttlMs: string): string {
  const ms = Number(ttlMs);
  return ms > 0 ? String(Math.ceil(ms / 1000)) : '';
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** Bytes the window made (a new key name) as `RedisBytes`, shown the way the worker shows keys. */
export function redisBytesFromBase64(base64: string): RedisBytes {
  const bytes = decodeBase64Bytes(base64);
  try {
    return { bytes: base64, display: strictUtf8.decode(bytes), isUtf8: true };
  } catch {
    let display = '';
    for (const byte of bytes) {
      if (byte === 0x5c) display += '\\\\';
      else if (byte === 0x22) display += '\\"';
      else if (byte >= 0x20 && byte < 0x7f) display += String.fromCharCode(byte);
      else display += `\\x${byte.toString(16).padStart(2, '0')}`;
    }
    return { bytes: base64, display, isUtf8: false };
  }
}
