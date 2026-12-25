// ──────────────────────────────────────────────
// bsonSize.ts: how many bytes a value takes as BSON, for the size limits on edits.
// ──────────────────────────────────────────────

import { utf8ByteLength } from '@shared/utils/utf8Size';
import { base64ByteLength } from './mongoScalars';
import type { MongoEntry, MongoValue } from './mongoValue';

/** The old binary subtype repeats its length inside the data. */
const OLD_BINARY_SUBTYPE = 2;

export function bsonByteLength(value: MongoValue): number {
  switch (value.kind) {
    case 'object':
      return documentByteLength(value.entries);
    case 'array':
      return documentByteLength(value.items.map((item, at) => [String(at), item]));
    case 'string':
    case 'symbol':
      return stringByteLength(value.value);
    case 'bool':
      return 1;
    case 'null':
    case 'undefined':
    case 'minKey':
    case 'maxKey':
      return 0;
    case 'int':
      return 4;
    case 'long':
    case 'double':
    case 'date':
    case 'timestamp':
      return 8;
    case 'decimal':
      return 16;
    case 'objectId':
      return 12;
    case 'binary':
      return 5 + base64ByteLength(value.base64) + (value.subtype === OLD_BINARY_SUBTYPE ? 4 : 0);
    case 'regex':
      return cstringByteLength(value.pattern) + cstringByteLength(value.options);
    case 'code':
      return value.scope
        ? 4 + stringByteLength(value.code) + bsonByteLength(value.scope)
        : stringByteLength(value.code);
    case 'dbPointer':
      return stringByteLength(value.namespace) + 12;
    default:
      return value satisfies never;
  }
}

/** A length, the fields (type byte, name, value) and a closing null byte. */
function documentByteLength(entries: readonly MongoEntry[]): number {
  return entries.reduce(
    (total, [key, value]) => total + 1 + cstringByteLength(key) + bsonByteLength(value),
    5
  );
}

function cstringByteLength(text: string): number {
  return utf8ByteLength(text) + 1;
}

function stringByteLength(text: string): number {
  return 4 + cstringByteLength(text);
}
