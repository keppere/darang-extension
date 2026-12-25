// ──────────────────────────────────────────────
// mongoReplies.ts: replies of commands as `MongoValue`, all read by `bsonReader.ts`.
// ──────────────────────────────────────────────

import { BSON, type Document } from 'mongodb';
import {
  mongoArray,
  mongoObject,
  objectEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import { readBson } from './bsonReader';

/**
 * For what the driver reads through a cursor. `RAW_READ` would do, but the code of a server error is then no plain number,
 * and the driver neither repeats a read after a change of the primary nor notices the change.
 */
export const RAW_DOCUMENTS = { raw: true } as const;

/** The driver then hands documents over as bytes, and the values beside them as BSON types. */
export const RAW_READ = {
  raw: true,
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true
} as const;

/** A document from a cursor, or the reply of a command, read with `RAW_READ`. */
export function replyDocument(reply: Document): MongoObject {
  if (reply instanceof Uint8Array) return readBson(reply);
  return mongoObject(Object.entries(reply).map(([name, value]) => [name, replyValue(value)]));
}

export function replyValue(value: unknown): MongoValue {
  // Binary data comes as a `Binary`, so bare bytes are a document.
  if (value instanceof Uint8Array) return readBson(value);
  if (Array.isArray(value)) return mongoArray(value.map(replyValue));
  return objectEntry(readBson(BSON.serialize({ value })), 'value') ?? { kind: 'undefined' };
}

/** A number inside a part of a reply, which is bytes as well. */
export function replyNumber(part: unknown, name: string): number | undefined {
  const document = replyValue(part);
  const value = document.kind === 'object' ? objectEntry(document, name) : undefined;
  return value && 'text' in value ? Number(value.text) : undefined;
}

/** A counter, which the driver hands out as a plain number. */
export function countValue(count: number): MongoValue {
  return { kind: count < 2 ** 31 ? 'int' : 'long', text: String(count) };
}
