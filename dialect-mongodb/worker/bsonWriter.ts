// ──────────────────────────────────────────────
// bsonWriter.ts: `MongoValue` as what the driver serializes. An object becomes a `Map`, which keeps the order of keys such as
// "1" and holds `__proto__` as an ordinary key.
// ──────────────────────────────────────────────

import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp,
  type CollationOptions,
  type Document
} from 'mongodb';
import type { MongoObject, MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';

/** A value the driver has no way to send. Nothing was sent. */
export class UnwritableValueError extends Error {}

/** The driver sends whatever `getTime` returns, and BSON dates reach further than JavaScript's. */
class FarDate extends Date {
  constructor(private readonly ms: number) {
    super(0);
  }

  override getTime(): number {
    return this.ms;
  }
}

function toDate(text: string): Date {
  const ms = Number(text);
  if (BigInt(ms) !== BigInt(text)) {
    throw new UnwritableValueError('A date this far from today cannot be written here.');
  }
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? new FarDate(ms) : date;
}

/** The driver types take any object as a document; a `Map` serializes as one. */
export function toBsonDocument(object: MongoObject): Document {
  const fields = new Map<string, unknown>();
  for (const [key, value] of object.entries) {
    if (key.includes('\0')) {
      throw new UnwritableValueError('A field name cannot have a null character in it.');
    }
    if (fields.has(key)) {
      throw new UnwritableValueError(`The field "${key}" is there twice, which cannot be written.`);
    }
    fields.set(key, toBson(value));
  }
  return fields;
}

export function toBson(value: MongoValue): unknown {
  switch (value.kind) {
    case 'object':
      return toBsonDocument(value);
    case 'array':
      return value.items.map(toBson);
    case 'string':
    case 'bool':
      return value.value;
    case 'null':
      return null;
    case 'int':
      return new Int32(Number(value.text));
    case 'long':
      return Long.fromString(value.text);
    case 'double':
      return new Double(Number(value.text));
    case 'decimal':
      return Decimal128.fromString(value.text);
    case 'date':
      return toDate(value.ms);
    case 'objectId':
      return new ObjectId(value.hex);
    case 'binary':
      return new Binary(Buffer.from(value.base64, 'base64'), value.subtype);
    case 'regex':
      return new BSONRegExp(value.pattern, value.options);
    case 'timestamp':
      return new Timestamp({ t: value.seconds, i: value.increment });
    case 'code':
      return new Code(value.code, value.scope && toBsonDocument(value.scope));
    case 'symbol':
      return new BSONSymbol(value.value);
    case 'minKey':
      return new MinKey();
    case 'maxKey':
      return new MaxKey();
    case 'undefined':
    case 'dbPointer':
      throw new UnwritableValueError(
        `A value of the old BSON type ${value.kind} can be read, but no longer written.`
      );
    default:
      return value satisfies never;
  }
}

export function collationOption(collation: MongoObject): CollationOptions {
  const { locale, ...rest } = Object.fromEntries(toBsonDocument(collation).entries()) as Document;
  return { ...rest, locale: String(locale) };
}
