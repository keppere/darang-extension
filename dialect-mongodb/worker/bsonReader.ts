// ──────────────────────────────────────────────
// bsonReader.ts: raw BSON as `MongoValue`, for the wire format, and `MongoValue` as what the driver writes. The driver's
// own objects would lose repeated keys, the order of integer-like keys and the difference between 1 and 1.0.
// ──────────────────────────────────────────────

import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  DBRef,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp
} from 'mongodb';
import { doubleValue } from '@ext/dialect-mongodb/shared/mongoScalars';
import {
  mongoArray,
  mongoBool,
  mongoObject,
  mongoString,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';

const OLD_BINARY_SUBTYPE = 2;

/** Reads one whole document. */
export function readBson(bytes: Uint8Array): MongoObject {
  return mongoObject(new BsonReader(bytes).document());
}

class BsonReader {
  private readonly buffer: Buffer;
  private at = 0;

  constructor(bytes: Uint8Array) {
    this.buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  document(): MongoEntry[] {
    const end = this.at + this.int32() - 1;
    const entries: MongoEntry[] = [];
    while (this.at < end) {
      const type = this.buffer.readUInt8(this.at++);
      const key = this.cstring();
      entries.push([key, this.value(type)]);
    }
    this.at = end + 1;
    return entries;
  }

  private value(type: number): MongoValue {
    switch (type) {
      case 0x01:
        return doubleValue(this.buffer.readDoubleLE(this.skip(8)));
      case 0x02:
        return mongoString(this.string());
      case 0x03:
        return mongoObject(this.document());
      case 0x04:
        return mongoArray(this.document().map(([, item]) => item));
      case 0x05:
        return this.binary();
      case 0x06:
        return { kind: 'undefined' };
      case 0x07:
        return { kind: 'objectId', hex: this.hex(12) };
      case 0x08:
        return mongoBool(this.buffer.readUInt8(this.at++) !== 0);
      case 0x09:
        return { kind: 'date', ms: this.int64() };
      case 0x0a:
        return { kind: 'null' };
      case 0x0b:
        return { kind: 'regex', pattern: this.cstring(), options: this.cstring() };
      case 0x0c:
        return { kind: 'dbPointer', namespace: this.string(), hex: this.hex(12) };
      case 0x0d:
        return { kind: 'code', code: this.string() };
      case 0x0e:
        return { kind: 'symbol', value: this.string() };
      case 0x0f:
        this.int32();
        return { kind: 'code', code: this.string(), scope: mongoObject(this.document()) };
      case 0x10:
        return { kind: 'int', text: String(this.int32()) };
      case 0x11: {
        const increment = this.buffer.readUInt32LE(this.skip(4));
        const seconds = this.buffer.readUInt32LE(this.skip(4));
        return { kind: 'timestamp', seconds, increment };
      }
      case 0x12:
        return { kind: 'long', text: this.int64() };
      case 0x13:
        return { kind: 'decimal', text: new Decimal128(this.bytes(16)).toString() };
      case 0xff:
        return { kind: 'minKey' };
      case 0x7f:
        return { kind: 'maxKey' };
      default:
        throw new Error(`The server sent a value of an unknown type (${type}).`);
    }
  }

  /** Moves past `length` bytes and gives where they start. */
  private skip(length: number): number {
    const start = this.at;
    this.at += length;
    return start;
  }

  /** A copy: what is made from it must not keep the whole reply in memory. */
  private bytes(length: number): Buffer {
    const start = this.skip(length);
    return Buffer.from(this.buffer.subarray(start, this.at));
  }

  private hex(length: number): string {
    const start = this.skip(length);
    return this.buffer.toString('hex', start, this.at);
  }

  private int32(): number {
    return this.buffer.readInt32LE(this.skip(4));
  }

  private int64(): string {
    return String(this.buffer.readBigInt64LE(this.skip(8)));
  }

  private cstring(): string {
    const end = this.buffer.indexOf(0, this.at);
    if (end === -1) throw new Error('The server sent a document that is cut off.');
    const text = this.buffer.toString('utf8', this.at, end);
    this.at = end + 1;
    return text;
  }

  /** A string knows its length, closing null byte included, and may hold null characters. */
  private string(): string {
    const length = this.int32();
    const start = this.skip(length);
    return this.buffer.toString('utf8', start, this.at - 1);
  }

  private binary(): MongoValue {
    const length = this.int32();
    const subtype = this.buffer.readUInt8(this.at++);
    // The old subtype repeats the length in front of the data.
    const start = this.skip(length) + (subtype === OLD_BINARY_SUBTYPE ? 4 : 0);
    return { kind: 'binary', base64: this.buffer.toString('base64', start, this.at), subtype };
  }
}

/** A value for a command. Objects become a `Map`, which keeps the order of all its keys. */
export function toDriverValue(value: MongoValue): unknown {
  switch (value.kind) {
    case 'object':
      return new Map(value.entries.map(([key, child]) => [key, toDriverValue(child)]));
    case 'array':
      return value.items.map(toDriverValue);
    case 'string':
    case 'bool':
      return value.value;
    case 'null':
      return null;
    // The driver drops or refuses JavaScript's own `undefined`; as a filter both mean the same.
    case 'undefined':
      return null;
    case 'minKey':
      return new MinKey();
    case 'maxKey':
      return new MaxKey();
    case 'int':
      return new Int32(value.text);
    case 'long':
      return Long.fromString(value.text);
    case 'double':
      return new Double(Number(value.text));
    case 'decimal':
      return Decimal128.fromString(value.text);
    case 'date':
      return new Date(Number(value.ms));
    case 'objectId':
      return ObjectId.createFromHexString(value.hex);
    case 'binary':
      return Binary.createFromBase64(value.base64, value.subtype);
    case 'regex':
      return new BSONRegExp(value.pattern, value.options);
    case 'timestamp':
      return new Timestamp({ t: value.seconds, i: value.increment });
    case 'code':
      return new Code(
        value.code,
        value.scope && (toDriverValue(value.scope) as Map<string, unknown>)
      );
    case 'symbol':
      return new BSONSymbol(value.value);
    case 'dbPointer':
      return new DBRef(value.namespace, ObjectId.createFromHexString(value.hex));
    default:
      return value satisfies never;
  }
}
