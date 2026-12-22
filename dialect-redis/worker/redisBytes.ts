// ──────────────────────────────────────────────
// Bytes ↔ `RedisBytes`: what crosses IPC is the exact bytes (base64) plus a display
// form, so a binary or non-UTF-8 key is addressed exactly and still shown readably.
// ──────────────────────────────────────────────

import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

/** redis-cli's quoting of binary text: printable ASCII as is, `\\` and `"` escaped, everything else as `\xhh`. */
export function escapeRedisBytes(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    if (byte === 0x5c) out += '\\\\';
    else if (byte === 0x22) out += '\\"';
    else if (byte >= 0x20 && byte < 0x7f) out += String.fromCharCode(byte);
    else out += `\\x${byte.toString(16).padStart(2, '0')}`;
  }
  return out;
}

/**
 * How many bytes at the end of `bytes` are the start of a UTF-8 sequence that a cut left incomplete (0 to 3), so a
 * value read up to a byte limit is still shown as text when only its cut tail is broken.
 */
function cutUtf8Tail(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const byte = bytes[bytes.length - back];
    if ((byte & 0xc0) === 0x80) continue; // a continuation byte: keep looking for the lead
    const needed = utf8SequenceLength(byte);
    return needed > back ? back : 0;
  }
  return 0;
}

/** How long a UTF-8 sequence this byte starts; 0 for a byte that starts none (ASCII is 1, `0xc0`, `0xc1`, `0xf5`+ none). */
function utf8SequenceLength(byte: number): number {
  if (byte < 0x80) return 1;
  if (byte >= 0xc2 && byte <= 0xdf) return 2;
  if (byte >= 0xe0 && byte <= 0xef) return 3;
  if (byte >= 0xf0 && byte <= 0xf4) return 4;
  return 0;
}

/** `truncated`: the bytes are the first part of a longer value, so an incomplete last character is not "binary". */
export function toRedisBytes(value: Buffer, { truncated = false } = {}): RedisBytes {
  const shown = truncated ? value.subarray(0, value.length - cutUtf8Tail(value)) : value;
  const text = decodeUtf8(shown);
  return {
    bytes: value.toString('base64'),
    display: text ?? escapeRedisBytes(value),
    isUtf8: text !== undefined
  };
}

export function fromBase64Key(key: string): Buffer {
  return Buffer.from(key, 'base64');
}

/** A reply element as bytes: node-redis gives a Buffer under the Buffer type mapping; anything else is its text. */
export function replyBytes(value: unknown): Buffer {
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value));
}

/** A reply element as text (a number, a status, a cursor): never through `Number`, so 2^53 and up stay exact. */
export function replyText(value: unknown): string {
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}
