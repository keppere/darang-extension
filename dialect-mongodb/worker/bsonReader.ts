// ──────────────────────────────────────────────
// bsonReader.ts: raw BSON as the server sent it, read into `MongoValue`. The driver's own decoder makes JavaScript objects,
// which lose repeated keys and the order of keys such as "1", and drops what it has no type for.
// ──────────────────────────────────────────────

import { Decimal128 } from 'mongodb';
import {
  MONGO_NULL,
  mongoArray,
  mongoBool,
  mongoObject,
  mongoString,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import { doubleValue, regexValue } from '@ext/dialect-mongodb/shared/mongoScalars';

const TYPE = {
  double: 0x01,
  string: 0x02,
  object: 0x03,
  array: 0x04,
  binary: 0x05,
  undefined: 0x06,
  objectId: 0x07,
  bool: 0x08,
  date: 0x09,
  null: 0x0a,
  regex: 0x0b,
  dbPointer: 0x0c,
  code: 0x0d,
  symbol: 0x0e,
  codeWithScope: 0x0f,
  int: 0x10,
  timestamp: 0x11,
  long: 0x12,
  decimal: 0x13,
  maxKey: 0x7f,
  minKey: 0xff
} as const;

const MIN_DOCUMENT_BYTES = 5;
/** This subtype repeats the length inside the data. */
const OLD_BINARY_SUBTYPE = 2;
/** The server stores up to 180 levels. */
const MAX_DEPTH = 250;
const REGEX_OPTIONS = 'ilmsux';

function malformed(): never {
  throw new Error('The server sent a document that cannot be read.');
}

/** Reads one document from the start of `bytes`. */
export function readBson(bytes: Uint8Array): MongoObject {
  return new BsonReader(bytes).document(0);
}

/** The top-level fields with these names, in the document's order. The others are skipped without decoding them. */
export function readBsonFields(bytes: Uint8Array, names: ReadonlySet<string>): MongoObject {
  return new BsonReader(bytes).document(0, names);
}

class BsonReader {
  private readonly bytes: Buffer;
  private at = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  document(depth: number, only?: ReadonlySet<string>): MongoObject {
    const entries: MongoEntry[] = [];
    this.fields(type => {
      const key = this.cstring();
      if (only && !only.has(key)) this.skip(type);
      else entries.push([key, this.value(type, depth)]);
    });
    return mongoObject(entries);
  }

  private array(depth: number): MongoValue {
    const items: MongoValue[] = [];
    this.fields(type => {
      this.cstring();
      items.push(this.value(type, depth));
    });
    return mongoArray(items);
  }

  private fields(read: (type: number) => void): void {
    const start = this.at;
    const end = start + this.size(MIN_DOCUMENT_BYTES);
    if (end > this.bytes.length) malformed();
    for (let type = this.byte(); type !== 0; type = this.byte()) read(type);
    if (this.at !== end) malformed();
  }

  private value(type: number, depth: number): MongoValue {
    if (depth > MAX_DEPTH) malformed();
    switch (type) {
      case TYPE.double:
        return doubleValue(this.take(8).readDoubleLE());
      case TYPE.string:
        return mongoString(this.string());
      case TYPE.object:
        return this.document(depth + 1);
      case TYPE.array:
        return this.array(depth + 1);
      case TYPE.binary:
        return this.binary();
      case TYPE.undefined:
        return { kind: 'undefined' };
      case TYPE.objectId:
        return { kind: 'objectId', hex: this.take(12).toString('hex') };
      case TYPE.bool:
        return mongoBool(this.byte() !== 0);
      case TYPE.date:
        return { kind: 'date', ms: this.long() };
      case TYPE.null:
        return MONGO_NULL;
      case TYPE.regex:
        return this.regex();
      case TYPE.dbPointer:
        return { kind: 'dbPointer', namespace: this.string(), hex: this.take(12).toString('hex') };
      case TYPE.code:
        return { kind: 'code', code: this.string() };
      case TYPE.symbol:
        return { kind: 'symbol', value: this.string() };
      case TYPE.codeWithScope:
        this.take(4);
        return { kind: 'code', code: this.string(), scope: this.document(depth + 1) };
      case TYPE.int:
        return { kind: 'int', text: String(this.take(4).readInt32LE()) };
      case TYPE.timestamp: {
        const increment = this.take(4).readUInt32LE();
        return { kind: 'timestamp', seconds: this.take(4).readUInt32LE(), increment };
      }
      case TYPE.long:
        return { kind: 'long', text: this.long() };
      case TYPE.decimal:
        return { kind: 'decimal', text: new Decimal128(Buffer.from(this.take(16))).toString() };
      case TYPE.minKey:
        return { kind: 'minKey' };
      case TYPE.maxKey:
        return { kind: 'maxKey' };
      default:
        return malformed();
    }
  }

  private skip(type: number): void {
    switch (type) {
      case TYPE.undefined:
      case TYPE.null:
      case TYPE.minKey:
      case TYPE.maxKey:
        return;
      case TYPE.bool:
        this.take(1);
        return;
      case TYPE.int:
        this.take(4);
        return;
      case TYPE.double:
      case TYPE.date:
      case TYPE.timestamp:
      case TYPE.long:
        this.take(8);
        return;
      case TYPE.objectId:
        this.take(12);
        return;
      case TYPE.decimal:
        this.take(16);
        return;
      case TYPE.string:
      case TYPE.code:
      case TYPE.symbol:
        this.take(this.size(1));
        return;
      case TYPE.object:
      case TYPE.array:
      case TYPE.codeWithScope:
        // These lengths count themselves.
        this.take(this.size(MIN_DOCUMENT_BYTES) - 4);
        return;
      case TYPE.binary:
        this.take(this.size(0) + 1);
        return;
      case TYPE.regex:
        this.cstring();
        this.cstring();
        return;
      case TYPE.dbPointer:
        this.take(this.size(1) + 12);
        return;
      default:
        malformed();
    }
  }

  private binary(): MongoValue {
    let size = this.size(0);
    const subtype = this.byte();
    if (subtype === OLD_BINARY_SUBTYPE) {
      const inner = this.size(0);
      if (inner !== size - 4) malformed();
      size = inner;
    }
    return { kind: 'binary', base64: this.take(size).toString('base64'), subtype };
  }

  private regex(): MongoValue {
    const pattern = this.cstring();
    const options = this.cstring();
    // An old driver may have stored options that BSON does not define.
    const known = [...REGEX_OPTIONS].filter(option => options.includes(option)).join('');
    return regexValue(pattern, known) ?? malformed();
  }

  private byte(): number {
    return this.take(1)[0];
  }

  private long(): string {
    return this.take(8).readBigInt64LE().toString();
  }

  private size(min: number): number {
    const size = this.take(4).readInt32LE();
    return size >= min ? size : malformed();
  }

  private string(): string {
    const text = this.take(this.size(1));
    return text.toString('utf8', 0, text.length - 1);
  }

  private cstring(): string {
    const end = this.bytes.indexOf(0, this.at);
    if (end === -1) malformed();
    const text = this.bytes.toString('utf8', this.at, end);
    this.at = end + 1;
    return text;
  }

  private take(count: number): Buffer {
    const start = this.at;
    this.at += count;
    if (this.at > this.bytes.length) malformed();
    return this.bytes.subarray(start, this.at);
  }
}
