// ──────────────────────────────────────────────
// What the editors type, turned into the base64 bytes the write ops take (R4). Text is UTF-8; hex is pairs of hex
// digits with any spacing.
// ──────────────────────────────────────────────

import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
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

function base64ToHex(base64: string): string {
  return Array.from(decodeBase64Bytes(base64), b => b.toString(16).padStart(2, '0')).join(' ');
}

/** What was typed, as base64 bytes; null when hex input is not hex. */
export function inputToBase64(input: string, mode: RedisBytesInputMode): string | null {
  return mode === 'hex' ? hexToBase64(input) : textToBase64(input);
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

/** What was typed, written in the other mode; empty when that cannot say the same bytes. */
export function inputInOtherMode(input: string, mode: RedisBytesInputMode): string {
  const bytes = inputToBase64(input, mode);
  if (bytes === null) return '';
  if (mode === 'text') return base64ToHex(bytes);
  const { display, isUtf8 } = redisBytesFromBase64(bytes);
  return isUtf8 ? display : '';
}

const ESCAPED = /\\(?:x([0-9a-fA-F]{2})|(["\\]))|([^\\])/gu;

/** The bytes behind the escaped text a binary value is shown as (`\xff`, `\\`, `\"`), or null when an escape is not one. */
function escapedToBase64(text: string): string | null {
  const bytes: number[] = [];
  let end = 0;
  for (const match of text.matchAll(ESCAPED)) {
    if (match.index !== end) return null;
    end += match[0].length;
    const [, hex, quoted, plain] = match;
    if (hex !== undefined) bytes.push(parseInt(hex, 16));
    else bytes.push(...new TextEncoder().encode(quoted ?? plain));
  }
  return end === text.length ? toBase64(Uint8Array.from(bytes)) : null;
}

/**
 * What was typed over `loaded`, as bytes: text for a text, escaped text for a binary value (which is shown so).
 * Null when an escape is wrong.
 */
export function typedToBase64(text: string, loaded?: RedisBytes): string | null {
  return loaded && !loaded.isUtf8 ? escapedToBase64(text) : textToBase64(text);
}
