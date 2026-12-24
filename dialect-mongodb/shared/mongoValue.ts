// ──────────────────────────────────────────────
// mongoValue.ts: a BSON value as plain data. Objects are ordered `[key, value]` pairs, never JavaScript objects, so
// field order, keys such as `__proto__`, integer-like keys and repeated keys survive. Numbers keep their text.
//
// `mongoEjson.ts` turns a value into the text that crosses IPC, `mongoShellText.ts` into the text a person reads.
// ──────────────────────────────────────────────

export type MongoEntry = readonly [key: string, value: MongoValue];

export interface MongoObject {
  readonly kind: 'object';
  readonly entries: readonly MongoEntry[];
}

export interface MongoArray {
  readonly kind: 'array';
  readonly items: readonly MongoValue[];
}

export type MongoValue =
  | MongoObject
  | MongoArray
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'null' | 'undefined' | 'minKey' | 'maxKey' }
  /** `text` is a decimal integer in range, without a plus sign, leading zeros or `-0`. */
  | { readonly kind: 'int' | 'long'; readonly text: string }
  /** `text` is a decimal number, `NaN`, `Infinity` or `-Infinity`; `doubleValue` writes the usual form. */
  | { readonly kind: 'double'; readonly text: string }
  | { readonly kind: 'decimal'; readonly text: string }
  /** Milliseconds since 1970 as 64-bit integer text, which reaches further than a JavaScript `Date`. */
  | { readonly kind: 'date'; readonly ms: string }
  | { readonly kind: 'objectId'; readonly hex: string }
  | { readonly kind: 'binary'; readonly base64: string; readonly subtype: number }
  | { readonly kind: 'regex'; readonly pattern: string; readonly options: string }
  | { readonly kind: 'timestamp'; readonly seconds: number; readonly increment: number }
  | { readonly kind: 'code'; readonly code: string; readonly scope?: MongoObject }
  | { readonly kind: 'symbol'; readonly value: string }
  | { readonly kind: 'dbPointer'; readonly namespace: string; readonly hex: string };

export type MongoValueKind = MongoValue['kind'];

/** The binary subtype of a value encrypted on the client. */
export const ENCRYPTED_BINARY_SUBTYPE = 6;
export const UUID_BINARY_SUBTYPE = 4;

export const MONGO_NULL: MongoValue = { kind: 'null' };

export function mongoObject(entries: readonly MongoEntry[] = []): MongoObject {
  return { kind: 'object', entries };
}

export function mongoArray(items: readonly MongoValue[] = []): MongoArray {
  return { kind: 'array', items };
}

export function mongoString(value: string): MongoValue {
  return { kind: 'string', value };
}

export function mongoBool(value: boolean): MongoValue {
  return { kind: 'bool', value };
}

/** The value of the first field with this name. */
export function objectEntry(object: MongoObject, key: string): MongoValue | undefined {
  return object.entries.find(([name]) => name === key)?.[1];
}

/** The object with one field set: in place when it is there, at the end when it is not. */
export function withEntry(object: MongoObject, key: string, value: MongoValue): MongoObject {
  const at = object.entries.findIndex(([name]) => name === key);
  const entries = [...object.entries];
  if (at === -1) entries.push([key, value]);
  else entries[at] = [key, value];
  return mongoObject(entries);
}

export function withoutEntry(object: MongoObject, key: string): MongoObject {
  return mongoObject(object.entries.filter(([name]) => name !== key));
}
