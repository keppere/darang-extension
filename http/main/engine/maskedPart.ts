import { open, type FileHandle } from 'node:fs/promises';
import { SECRET_MASK } from '@ext/http/shared/markedText';
import type { HttpBodyPart } from '@ext/http/shared/send.types';
import type { StoredBody } from './bodyStore';

/** A character takes up to four bytes: a start that is a multiple of four is never inside a UTF-16 unit. */
const ALIGNMENT = 4;

/** In these, a byte alone does not tell whether a character starts there, so they are read from the beginning. */
const NEEDS_START = new Set([
  'big5',
  'euc-jp',
  'euc-kr',
  'gb18030',
  'gbk',
  'iso-2022-jp',
  'shift_jis'
]);

async function readRange(file: FileHandle, start: number, end: number): Promise<Buffer> {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await file.read(buffer, length, buffer.length - length, start + length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}

/**
 * One part of a text file with its secrets masked. The bytes around the part are read too, so a secret that lies across
 * its edge is found: the part it starts in shows the mask, and the next one leaves the rest of it out. A character cut
 * by the end of the part belongs to the next one. So parts read one after another give the whole masked text.
 */
export async function readMaskedPart(
  path: string,
  { size, charset, findSecrets, longestSecret }: StoredBody,
  start: number,
  length: number
): Promise<HttpBodyPart> {
  const from = Math.min(Math.max(0, Math.floor(start)), size);
  const end = Math.min(from + Math.max(0, Math.floor(length)), size);
  const margin = longestSecret + ALIGNMENT;
  const decoder = new TextDecoder(charset);
  const before = NEEDS_START.has(decoder.encoding)
    ? 0
    : Math.max(0, Math.floor((from - margin) / ALIGNMENT) * ALIGNMENT);
  const file = await open(path, 'r');
  try {
    const bytes = await readRange(file, before, Math.min(end + margin, size));
    const lead = decoder.decode(bytes.subarray(0, from - before), { stream: true });
    const part = decoder.decode(bytes.subarray(from - before, end - before), {
      stream: end < size
    });
    const rest = end < size ? decoder.decode(bytes.subarray(end - before)) : '';

    const text = lead + part + rest;
    const [first, last] = [lead.length, lead.length + part.length];
    let masked = '';
    let position = first;
    for (const span of findSecrets(text).secrets) {
      if (span.end <= first || span.start >= last) continue;
      if (span.start >= first) masked += text.slice(position, span.start) + SECRET_MASK;
      position = Math.min(span.end, last);
    }
    return { text: masked + text.slice(position, last), start: from, end };
  } finally {
    await file.close();
  }
}

/** How many bytes the longest secret can take: `\u0041` is six for one character, in any charset four times that. */
export function longestSecretBytes(secrets: readonly { value: string }[]): number {
  const longest = Math.max(0, ...secrets.map(({ value }) => value.length));
  return longest * 6 * 4;
}
