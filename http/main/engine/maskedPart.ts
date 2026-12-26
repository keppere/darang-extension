import { open, type FileHandle } from 'node:fs/promises';
import { SECRET_MASK } from '@ext/http/shared/markedText';
import type { SecretFinder } from '@ext/http/shared/secretFinder';
import type { HttpBodyPart } from '@ext/http/shared/send.types';

/** A character takes up to four bytes: a start that is a multiple of four is never inside a UTF-16 unit. */
const ALIGNMENT = 4;

/** Text in a file, in an encoding where any byte tells whether a character starts there. */
export interface TextFile {
  path: string;
  size: number;
  /** For `TextDecoder`. */
  charset: string;
  findSecrets: SecretFinder;
  /** The longest a secret can be once it is encoded, in bytes. */
  longestSecret: number;
}

export async function readBytes(file: FileHandle, start: number, end: number): Promise<Buffer> {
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
export async function readMasked(
  file: FileHandle,
  { size, charset, findSecrets, longestSecret }: TextFile,
  start: number,
  length: number
): Promise<HttpBodyPart> {
  const from = Math.min(Math.max(0, Math.floor(start)), size);
  const end = Math.min(from + Math.max(0, Math.floor(length)), size);
  const margin = longestSecret + ALIGNMENT;
  const decoder = new TextDecoder(charset);
  const before = Math.max(0, Math.floor((from - margin) / ALIGNMENT) * ALIGNMENT);
  const bytes = await readBytes(file, before, Math.min(end + margin, size));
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
}

const SEARCHED_BYTES = 1024 * 1024;

/** Whether a secret is anywhere in the file, read piece by piece. */
export async function holdsSecret(
  { path, size, charset, findSecrets, longestSecret }: TextFile,
  signal: AbortSignal
): Promise<boolean> {
  const decoder = new TextDecoder(charset);
  const file = await open(path, 'r');
  try {
    for (let start = 0; start < size; start += SEARCHED_BYTES) {
      signal.throwIfAborted();
      const end = Math.min(start + SEARCHED_BYTES + longestSecret + ALIGNMENT, size);
      const text = decoder.decode(await readBytes(file, start, end));
      if (findSecrets(text).secrets.length > 0) return true;
    }
    return false;
  } finally {
    await file.close();
  }
}

export async function readMaskedPart(
  body: TextFile,
  start: number,
  length: number
): Promise<HttpBodyPart> {
  const file = await open(body.path, 'r');
  try {
    return await readMasked(file, body, start, length);
  } finally {
    await file.close();
  }
}

/**
 * How many bytes the longest secret can take. A backslash in four strings of JSON is sixteen characters, and a control
 * character of a JSON body that is encoded twice for an address is thirty, each of up to four bytes.
 */
export function longestSecretBytes(secrets: readonly { value: string }[]): number {
  const longest = Math.max(0, ...secrets.map(({ value }) => value.length));
  return longest * 32 * 4;
}
