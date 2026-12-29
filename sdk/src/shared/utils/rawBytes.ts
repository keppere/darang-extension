// Text of a file that is not all UTF-8. Each byte that belongs to no character stands in the text as a lone low surrogate
// (0x80–0xFF as U+DC80–U+DCFF), which no UTF-8 text decodes to, so the bytes can be written again exactly as they were.
import { isUtf8 } from 'node:buffer';

const RAW_BASE = 0xdc00;
const RAW_CHARACTER = /[\uDC80-\uDCFF]/u;

export const hasRawBytes = (text: string): boolean => RAW_CHARACTER.test(text);

/** `text` with U+FFFD for each raw byte, to show or to send where only characters can go. */
export const withoutRawBytes = (text: string): string =>
  text.replace(/[\uDC80-\uDCFF]/gu, '\uFFFD');

const isContinuation = (byte: number | undefined): boolean =>
  byte !== undefined && (byte & 0xc0) === 0x80;

/** How many bytes the character that starts with `lead` has; 0 when none does. */
function characterLength(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead >= 0xc2 && lead <= 0xdf) return 2;
  if (lead >= 0xe0 && lead <= 0xef) return 3;
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  return 0;
}

/** The code point at `at`, or -1 when the bytes there are no character (overlong, a surrogate, cut short). */
function codePointAt(bytes: Uint8Array, at: number, length: number): number {
  const [first, second, third, fourth] = [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]];
  if (!isContinuation(second)) return -1;
  if (length === 2) return ((first & 0x1f) << 6) | (second & 0x3f);
  if (!isContinuation(third)) return -1;
  if (length === 3) {
    const code = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);
    return code < 0x800 || (code >= 0xd800 && code <= 0xdfff) ? -1 : code;
  }
  if (!isContinuation(fourth)) return -1;
  const code =
    ((first & 0x07) << 18) | ((second & 0x3f) << 12) | ((third & 0x3f) << 6) | (fourth & 0x3f);
  return code < 0x10000 || code > 0x10ffff ? -1 : code;
}

function decodeKeepingBytes(bytes: Uint8Array): string {
  const units = new Uint16Array(bytes.length);
  let size = 0;
  for (let i = 0; i < bytes.length;) {
    const length = characterLength(bytes[i]);
    if (length === 1) {
      units[size++] = bytes[i++];
      continue;
    }
    const code = length === 0 ? -1 : codePointAt(bytes, i, length);
    if (code === -1) {
      units[size++] = RAW_BASE + bytes[i++];
      continue;
    }
    if (code < 0x10000) units[size++] = code;
    else {
      units[size++] = 0xd7c0 + (code >> 10);
      units[size++] = RAW_BASE + (code & 0x3ff);
    }
    i += length;
  }
  return Buffer.from(units.buffer, 0, size * 2).toString('utf16le');
}

/** How many bytes at the end may be the start of a character that the next chunk completes. */
function unfinishedLength(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const byte = bytes[bytes.length - back];
    if (isContinuation(byte)) continue;
    return characterLength(byte) > back ? back : 0;
  }
  return 0;
}

/** Decodes UTF-8 that comes in chunks, and keeps every byte that is none. */
export class RawByteDecoder {
  private unfinished: Buffer = Buffer.alloc(0);
  /** Whether a byte that is no UTF-8 has come so far. */
  hasRawBytes = false;

  write(chunk: Buffer): string {
    const bytes = this.unfinished.length > 0 ? Buffer.concat([this.unfinished, chunk]) : chunk;
    const end = bytes.length - unfinishedLength(bytes);
    this.unfinished = Buffer.from(bytes.subarray(end));
    return this.decode(bytes.subarray(0, end));
  }

  end(): string {
    const rest = this.unfinished;
    this.unfinished = Buffer.alloc(0);
    return this.decode(rest);
  }

  private decode(bytes: Buffer): string {
    if (isUtf8(bytes)) return bytes.toString('utf8');
    this.hasRawBytes = true;
    return decodeKeepingBytes(bytes);
  }
}

/** How many bytes `encodeRawBytes` makes of `text`. */
export function encodedLength(text: string): number {
  const length = Buffer.byteLength(text, 'utf8');
  if (!hasRawBytes(text)) return length;
  let rawCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i) ?? 0;
    if (code >= RAW_BASE + 0x80 && code <= RAW_BASE + 0xff) rawCount++;
    else if (code > 0xffff) i++;
  }
  // UTF-8 has three bytes for the U+FFFD that it writes for each of them.
  return length - 2 * rawCount;
}

/** The bytes that `RawByteDecoder` made `text` from. */
export function encodeRawBytes(text: string): Buffer {
  if (!hasRawBytes(text)) return Buffer.from(text, 'utf8');
  const bytes = Buffer.allocUnsafe(encodedLength(text));
  let size = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i) ?? 0;
    if (code < 0x80) bytes[size++] = code;
    else if (code >= RAW_BASE + 0x80 && code <= RAW_BASE + 0xff) bytes[size++] = code - RAW_BASE;
    else if (code < 0x800) {
      bytes[size++] = 0xc0 | (code >> 6);
      bytes[size++] = 0x80 | (code & 0x3f);
    } else if (code < 0x10000) {
      bytes[size++] = 0xe0 | (code >> 12);
      bytes[size++] = 0x80 | ((code >> 6) & 0x3f);
      bytes[size++] = 0x80 | (code & 0x3f);
    } else {
      bytes[size++] = 0xf0 | (code >> 18);
      bytes[size++] = 0x80 | ((code >> 12) & 0x3f);
      bytes[size++] = 0x80 | ((code >> 6) & 0x3f);
      bytes[size++] = 0x80 | (code & 0x3f);
      i++;
    }
  }
  return bytes;
}
