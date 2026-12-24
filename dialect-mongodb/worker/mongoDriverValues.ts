// ──────────────────────────────────────────────
// mongoDriverValues.ts: `MongoValue` to what the driver sends, and what the driver returns back to `MongoValue`.
//
// Reads must pass `TYPED_READ`, or the driver turns 64-bit integers, decimals and binaries into JavaScript values.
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
  type Document
} from 'mongodb';
import { isRecord } from '@shared/utils/guards';
import { mongoError } from '@ext/dialect-mongodb/shared';
import {
  mongoArray,
  mongoBool,
  mongoObject,
  mongoString,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import { doubleValue } from '@ext/dialect-mongodb/shared/mongoScalars';

/** Driver options that keep every BSON type of a reply. */
export const TYPED_READ = {
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true
} as const;

/** The largest time a JavaScript `Date` holds, either way from 1970. */
const MAX_DATE_MS = 8.64e15;

/**
 * Keys a plain object cannot hold as they are: integers would move to the front, `__proto__` would vanish, and the
 * driver would take an object with `_bsontype` for one of its own types.
 */
function needsMap(object: MongoObject): boolean {
  return object.entries.some(
    ([key]) => key === '__proto__' || key === '_bsontype' || /^(?:0|[1-9]\d{0,9})$/.test(key)
  );
}

/** An object for the driver: plain, or a `Map` where only that keeps its fields as they are. */
export function toDriverDocument(object: MongoObject): Document {
  const pairs = object.entries.map(([key, value]): [string, unknown] => [
    key,
    toDriverValue(value)
  ]);
  return needsMap(object) ? new Map(pairs) : Object.fromEntries(pairs);
}

export function toDriverValue(value: MongoValue): unknown {
  switch (value.kind) {
    case 'object':
      return toDriverDocument(value);
    case 'array':
      return value.items.map(toDriverValue);
    case 'string':
    case 'bool':
      return value.value;
    case 'null':
      return null;
    // BSON's own undefined is deprecated, and mongosh sends null as well.
    case 'undefined':
      return null;
    case 'minKey':
      return new MinKey();
    case 'maxKey':
      return new MaxKey();
    case 'int':
      return new Int32(Number(value.text));
    case 'long':
      return Long.fromString(value.text);
    case 'double':
      return new Double(Number(value.text));
    case 'decimal':
      return Decimal128.fromString(value.text);
    case 'date': {
      const ms = Number(value.ms);
      if (Math.abs(ms) > MAX_DATE_MS) {
        throw mongoError('MONGO_UNSUPPORTED', 'This date is outside the range Darang can send.');
      }
      return new Date(ms);
    }
    case 'objectId':
      return new ObjectId(value.hex);
    case 'binary':
      return new Binary(Buffer.from(value.base64, 'base64'), value.subtype);
    case 'regex':
      return new BSONRegExp(value.pattern, value.options);
    case 'timestamp':
      return new Timestamp({ t: value.seconds, i: value.increment });
    case 'code':
      return new Code(value.code, value.scope && toDriverDocument(value.scope));
    case 'symbol':
      return new BSONSymbol(value.value);
    case 'dbPointer':
      throw mongoError('MONGO_UNSUPPORTED', 'DBPointer is deprecated and cannot be sent.');
    default:
      return value satisfies never;
  }
}

/** A reply document, read with `TYPED_READ`, as a value. */
export function fromDriverDocument(document: Document): MongoObject {
  const entries = document instanceof Map ? [...document] : Object.entries(document);
  return mongoObject(entries.map(([key, value]) => [String(key), fromDriverValue(value)]));
}

export function fromDriverValue(value: unknown): MongoValue {
  if (value === null) return { kind: 'null' };
  if (value === undefined) return { kind: 'undefined' };
  if (typeof value === 'string') return mongoString(value);
  if (typeof value === 'boolean') return mongoBool(value);
  if (typeof value === 'number') return numberValue(value);
  if (typeof value === 'bigint') return { kind: 'long', text: String(value) };
  if (Array.isArray(value)) return mongoArray(value.map(fromDriverValue));
  if (value instanceof Date) return { kind: 'date', ms: String(value.getTime()) };
  if (value instanceof RegExp) {
    return { kind: 'regex', pattern: value.source, options: value.flags.replace('g', '') };
  }
  return isRecord(value) ? fromDriverObject(value) : mongoString(String(value));
}

/** Counters the driver itself hands out as plain numbers. */
function numberValue(value: number): MongoValue {
  if (!Number.isSafeInteger(value) || Object.is(value, -0)) return doubleValue(value);
  return { kind: Math.abs(value) < 2 ** 31 ? 'int' : 'long', text: String(value) };
}

function fromDriverObject(value: object): MongoValue {
  if (value instanceof Int32) return { kind: 'int', text: String(value.value) };
  // A `Timestamp` is a `Long` underneath, so it goes first.
  if (value instanceof Timestamp) {
    return { kind: 'timestamp', seconds: value.t, increment: value.i };
  }
  if (value instanceof Long) return { kind: 'long', text: value.toString() };
  if (value instanceof Double) return doubleValue(value.value);
  if (value instanceof Decimal128) return { kind: 'decimal', text: value.toString() };
  if (value instanceof ObjectId) return { kind: 'objectId', hex: value.toHexString() };
  if (value instanceof Binary) {
    return { kind: 'binary', base64: value.toString('base64'), subtype: value.sub_type };
  }
  if (value instanceof BSONRegExp) {
    return { kind: 'regex', pattern: value.pattern, options: value.options };
  }
  if (value instanceof BSONSymbol) return { kind: 'symbol', value: value.value };
  if (value instanceof MinKey) return { kind: 'minKey' };
  if (value instanceof MaxKey) return { kind: 'maxKey' };
  if (value instanceof Code) {
    const scope = value.scope ? fromDriverDocument(value.scope) : undefined;
    return { kind: 'code', code: value.code, ...(scope ? { scope } : {}) };
  }
  if ('_bsontype' in value && value._bsontype === 'DBRef') return dbRefValue(value);
  return fromDriverDocument(value);
}

/** The driver makes a class of `{ $ref, $id }` documents; here they stay documents. */
function dbRefValue(value: object): MongoValue {
  const { collection, oid, db, fields } = value as {
    collection: string;
    oid: unknown;
    db?: string;
    fields?: Document;
  };
  return mongoObject([
    ['$ref', mongoString(collection)],
    ['$id', fromDriverValue(oid)],
    ...(db ? [['$db', mongoString(db)] as const] : []),
    ...(fields ? fromDriverDocument(fields).entries : [])
  ]);
}
