// ──────────────────────────────────────────────
// mongoEjson.ts: the wire format, canonical Extended JSON v2 text, read into and written from `MongoValue`.
//
// THE ESCAPE. In EJSON an object whose keys are wrapper names (`$oid`, `$date`, …) stands for a BSON scalar, so a
// document that really holds such a key would be misread. The rule, for every writer of this format:
//
//   An object that has at least one key listed in `RESERVED_KEYS`, at any position, is written as
//     {"$darangObject":[["<key>",<value>],["<key>",<value>],…]}
//   with its fields in order and each value in this same format. Every other object is written as a plain JSON object,
//   its fields in order, repeated keys included.
//
// `$darangObject` is itself reserved, so a document that holds that key is escaped too. Only the listed names count:
// `$gt`, `$ref` or `$id` need no escape, which keeps filters and DBRefs readable. The reader is strict in return: an
// object with a reserved key that is not exactly one of the wrappers is an error, never a guess.
//
// The worker must read and write this format with this file: turn raw BSON into `MongoValue` and call `writeEjson`.
// The driver's own `EJSON` knows neither the escape nor field order for integer-like keys, and drops repeated keys.
// ──────────────────────────────────────────────

import {
  binaryValue,
  dateValue,
  decimalValue,
  doubleFromText,
  intValue,
  longValue,
  objectIdValue,
  regexValue,
  timestampValue
} from './mongoScalars';
import {
  MONGO_NULL,
  mongoArray,
  mongoBool,
  mongoObject,
  mongoString,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from './mongoValue';

export const ESCAPE_KEY = '$darangObject';

export const RESERVED_KEYS: ReadonlySet<string> = new Set([
  ESCAPE_KEY,
  '$numberInt',
  '$numberLong',
  '$numberDouble',
  '$numberDecimal',
  '$date',
  '$oid',
  '$binary',
  '$regularExpression',
  '$timestamp',
  '$code',
  '$scope',
  '$symbol',
  '$dbPointer',
  '$undefined',
  '$minKey',
  '$maxKey'
]);

/** BSON nests at most 200 levels deep, and an escaped object takes three JSON levels. */
const MAX_JSON_DEPTH = 1000;

export class EjsonError extends Error {
  constructor(
    /** The message without the place. */
    readonly problem: string,
    readonly offset: number
  ) {
    super(`${problem} (at ${offset})`);
    this.name = 'EjsonError';
  }
}

// ── Writing ──

export function writeEjson(value: MongoValue): string {
  switch (value.kind) {
    case 'object':
      return writeObject(value);
    case 'array':
      return `[${value.items.map(writeEjson).join(',')}]`;
    case 'string':
      return JSON.stringify(value.value);
    case 'bool':
      return String(value.value);
    case 'null':
      return 'null';
    case 'undefined':
      return '{"$undefined":true}';
    case 'minKey':
      return '{"$minKey":1}';
    case 'maxKey':
      return '{"$maxKey":1}';
    case 'int':
      return `{"$numberInt":"${value.text}"}`;
    case 'long':
      return `{"$numberLong":"${value.text}"}`;
    case 'double':
      return `{"$numberDouble":"${value.text}"}`;
    case 'decimal':
      return `{"$numberDecimal":"${value.text}"}`;
    case 'date':
      return `{"$date":{"$numberLong":"${value.ms}"}}`;
    case 'objectId':
      return `{"$oid":"${value.hex}"}`;
    case 'binary': {
      const subtype = value.subtype.toString(16).padStart(2, '0');
      return `{"$binary":{"base64":"${value.base64}","subType":"${subtype}"}}`;
    }
    case 'regex': {
      const pattern = JSON.stringify(value.pattern);
      return `{"$regularExpression":{"pattern":${pattern},"options":"${value.options}"}}`;
    }
    case 'timestamp':
      return `{"$timestamp":{"t":${value.seconds},"i":${value.increment}}}`;
    case 'code': {
      const code = `"$code":${JSON.stringify(value.code)}`;
      return value.scope ? `{${code},"$scope":${writeObject(value.scope)}}` : `{${code}}`;
    }
    case 'symbol':
      return `{"$symbol":${JSON.stringify(value.value)}}`;
    case 'dbPointer': {
      const namespace = JSON.stringify(value.namespace);
      return `{"$dbPointer":{"$ref":${namespace},"$id":{"$oid":"${value.hex}"}}}`;
    }
    default:
      return value satisfies never;
  }
}

function writeObject(object: MongoObject): string {
  if (object.entries.some(([key]) => RESERVED_KEYS.has(key))) {
    const pairs = object.entries.map(
      ([key, value]) => `[${JSON.stringify(key)},${writeEjson(value)}]`
    );
    return `{"${ESCAPE_KEY}":[${pairs.join(',')}]}`;
  }
  const fields = object.entries.map(
    ([key, value]) => `${JSON.stringify(key)}:${writeEjson(value)}`
  );
  return `{${fields.join(',')}}`;
}

/** Same type, same text, same field order. */
export function sameMongoValue(
  left: MongoValue | undefined,
  right: MongoValue | undefined
): boolean {
  if (!left || !right) return left === right;
  return left === right || (left.kind === right.kind && writeEjson(left) === writeEjson(right));
}

// ── Reading JSON text, keeping order, repeated keys and number text (`JSON.parse` keeps none of them) ──

export type JsonNode = { readonly at: number } & (
  | { readonly type: 'object'; readonly entries: readonly (readonly [string, JsonNode])[] }
  | { readonly type: 'array'; readonly items: readonly JsonNode[] }
  | { readonly type: 'string' | 'number'; readonly text: string }
  | { readonly type: 'literal'; readonly value: boolean | null }
);

const NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const SPACE_RE = /[ \t\n\r]*/y;
const LITERALS = [
  ['true', true],
  ['false', false],
  ['null', null]
] as const;

class JsonReader {
  private at = 0;

  constructor(private readonly text: string) {}

  read(): JsonNode {
    const node = this.value(0);
    this.space();
    if (this.at < this.text.length) this.fail('Unexpected text after the value');
    return node;
  }

  private fail(message: string): never {
    throw new EjsonError(message, this.at);
  }

  private space(): void {
    SPACE_RE.lastIndex = this.at;
    SPACE_RE.test(this.text);
    this.at = SPACE_RE.lastIndex;
  }

  /** Moves past `char`, and the space before it, if it comes next. */
  private skip(char: string): boolean {
    this.space();
    if (this.text[this.at] !== char) return false;
    this.at++;
    return true;
  }

  private value(depth: number): JsonNode {
    if (depth > MAX_JSON_DEPTH) this.fail('The value is nested too deeply');
    this.space();
    const at = this.at;
    if (this.skip('{')) return { at, type: 'object', entries: this.members(depth) };
    if (this.skip('[')) {
      return { at, type: 'array', items: this.list(']', () => this.value(depth + 1)) };
    }
    if (this.text[at] === '"') return { at, type: 'string', text: this.string() };
    for (const [word, value] of LITERALS) {
      if (this.text.startsWith(word, at)) {
        this.at += word.length;
        return { at, type: 'literal', value };
      }
    }
    NUMBER_RE.lastIndex = at;
    const number = NUMBER_RE.exec(this.text);
    if (!number) this.fail('Expected a JSON value');
    this.at = NUMBER_RE.lastIndex;
    return { at, type: 'number', text: number[0] };
  }

  private members(depth: number): (readonly [string, JsonNode])[] {
    return this.list('}', () => {
      this.space();
      const key = this.string();
      if (!this.skip(':')) this.fail('Expected ":"');
      return [key, this.value(depth + 1)] as const;
    });
  }

  private list<T>(close: string, readItem: () => T): T[] {
    const items: T[] = [];
    if (this.skip(close)) return items;
    do items.push(readItem());
    while (this.skip(','));
    if (!this.skip(close)) this.fail(`Expected "," or "${close}"`);
    return items;
  }

  private string(): string {
    if (this.text[this.at] !== '"') this.fail('Expected a string');
    let end = this.at;
    do {
      end = this.text.indexOf('"', end + 1);
      if (end === -1) this.fail('The string is not closed');
    } while (this.isEscaped(end));
    const quoted = this.text.slice(this.at, end + 1);
    try {
      const value = JSON.parse(quoted) as string;
      this.at = end + 1;
      return value;
    } catch {
      return this.fail('The string holds an invalid escape or a control character');
    }
  }

  private isEscaped(quote: number): boolean {
    let backslashes = 0;
    while (this.text[quote - 1 - backslashes] === '\\') backslashes++;
    return backslashes % 2 === 1;
  }
}

// ── Reading values ──

/**
 * Reads what this format does not have: a bare number, or an object with a reserved key that is none of the wrappers.
 * Undefined makes it an error, as it is when no reader is given.
 */
export type ForeignEjsonReader = (node: JsonNode) => MongoValue | undefined;

export function readEjson(text: string, foreign?: ForeignEjsonReader): MongoValue {
  return toValue(new JsonReader(text).read(), foreign);
}

/** Reads text that must hold a document. */
export function readEjsonObject(text: string): MongoObject {
  const value = readEjson(text);
  if (value.kind !== 'object') throw new EjsonError('Expected a document', 0);
  return value;
}

function toValue(node: JsonNode, foreign?: ForeignEjsonReader): MongoValue {
  switch (node.type) {
    case 'array':
      return mongoArray(node.items.map(item => toValue(item, foreign)));
    case 'string':
      return mongoString(node.text);
    case 'literal':
      return node.value === null ? MONGO_NULL : mongoBool(node.value);
    case 'number': {
      const value = foreign?.(node);
      if (value) return value;
      throw new EjsonError('A number needs its type, such as {"$numberInt":"1"}', node.at);
    }
    case 'object': {
      const wrapped = node.entries.some(([key]) => RESERVED_KEYS.has(key));
      if (!wrapped) {
        return mongoObject(node.entries.map(([key, value]) => [key, toValue(value, foreign)]));
      }
      const value = readWrapper(node.entries, foreign) ?? foreign?.(node);
      if (!value) throw new EjsonError('Malformed Extended JSON value', node.at);
      return value;
    }
    default:
      return node satisfies never;
  }
}

/** The values of exactly these keys, in this order, or undefined when the object has others. */
export function fieldsOf(
  entries: readonly (readonly [string, JsonNode])[],
  keys: readonly string[]
): JsonNode[] | undefined {
  if (entries.length !== keys.length) return undefined;
  const values = keys.flatMap(key => entries.find(([name]) => name === key)?.[1] ?? []);
  return values.length === keys.length ? values : undefined;
}

export function textOf(node: JsonNode | undefined): string | undefined {
  return node?.type === 'string' ? node.text : undefined;
}

function textFields(node: JsonNode, keys: readonly string[]): string[] | undefined {
  const values = node.type === 'object' ? fieldsOf(node.entries, keys) : undefined;
  const texts = values?.flatMap(value => textOf(value) ?? []);
  return texts?.length === keys.length ? texts : undefined;
}

/** Wrappers around one string: `{"$oid":"…"}`. */
const TEXT_WRAPPERS: ReadonlyMap<string, (text: string) => MongoValue | undefined> = new Map([
  ['$numberInt', intValue],
  ['$numberLong', longValue],
  ['$numberDouble', doubleFromText],
  ['$numberDecimal', decimalValue],
  ['$oid', objectIdValue],
  ['$code', (code: string): MongoValue => ({ kind: 'code', code })],
  ['$symbol', (value: string): MongoValue => ({ kind: 'symbol', value })]
]);

function readWrapper(
  entries: readonly (readonly [string, JsonNode])[],
  foreign: ForeignEjsonReader | undefined
): MongoValue | undefined {
  const codeWithScope = fieldsOf(entries, ['$code', '$scope']);
  if (codeWithScope) {
    const code = textOf(codeWithScope[0]);
    const scope = toValue(codeWithScope[1], foreign);
    return code !== undefined && scope.kind === 'object'
      ? { kind: 'code', code, scope }
      : undefined;
  }
  if (entries.length !== 1) return undefined;
  const [key, content] = entries[0];
  const text = textOf(content);
  if (text !== undefined) return TEXT_WRAPPERS.get(key)?.(text);
  switch (key) {
    case ESCAPE_KEY:
      return readEscaped(content, foreign);
    case '$undefined':
      return content.type === 'literal' && content.value === true
        ? { kind: 'undefined' }
        : undefined;
    case '$minKey':
    case '$maxKey':
      if (content.type !== 'number' || content.text !== '1') return undefined;
      return { kind: key === '$minKey' ? 'minKey' : 'maxKey' };
    case '$date': {
      const ms = textFields(content, ['$numberLong']);
      return ms && dateValue(ms[0]);
    }
    case '$binary': {
      const parts = textFields(content, ['base64', 'subType']);
      if (!parts || !/^[0-9a-f]{1,2}$/i.test(parts[1])) return undefined;
      return binaryValue(parts[0], parseInt(parts[1], 16));
    }
    case '$regularExpression': {
      const parts = textFields(content, ['pattern', 'options']);
      return parts && regexValue(parts[0], parts[1]);
    }
    case '$timestamp':
      return readTimestamp(content);
    case '$dbPointer':
      return readDbPointer(content);
    default:
      return undefined;
  }
}

function readEscaped(
  content: JsonNode,
  foreign: ForeignEjsonReader | undefined
): MongoValue | undefined {
  if (content.type !== 'array') return undefined;
  const entries: MongoEntry[] = [];
  for (const pair of content.items) {
    if (pair.type !== 'array' || pair.items.length !== 2) return undefined;
    const key = textOf(pair.items[0]);
    if (key === undefined) return undefined;
    entries.push([key, toValue(pair.items[1], foreign)]);
  }
  return mongoObject(entries);
}

function readTimestamp(content: JsonNode): MongoValue | undefined {
  const parts = content.type === 'object' ? fieldsOf(content.entries, ['t', 'i']) : undefined;
  const numbers = parts?.flatMap(part => (part.type === 'number' ? Number(part.text) : []));
  return numbers?.length === 2 ? timestampValue(numbers[0], numbers[1]) : undefined;
}

function readDbPointer(content: JsonNode): MongoValue | undefined {
  const parts = content.type === 'object' ? fieldsOf(content.entries, ['$ref', '$id']) : undefined;
  if (!parts) return undefined;
  const namespace = textOf(parts[0]);
  const id = toValue(parts[1]);
  if (namespace === undefined || id.kind !== 'objectId') return undefined;
  return { kind: 'dbPointer', namespace, hex: id.hex };
}
