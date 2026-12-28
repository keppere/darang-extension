// ──────────────────────────────────────────────
// readValue.ts: a literal or a constructor call in the syntax tree as a `MongoValue`. Nothing is evaluated: a node is
// one of the forms below or an error.
// ──────────────────────────────────────────────

import type {
  CallExpression,
  Expression,
  Literal,
  NewExpression,
  ObjectExpression,
  Property,
  SpreadElement
} from 'acorn';
import {
  doubleValue,
  intValue,
  binaryValue,
  dateValue,
  decimalValue,
  hexToBase64,
  longValue,
  objectIdValue,
  regexValue,
  timestampValue
} from '../mongoScalars';
import {
  MONGO_NULL,
  UUID_BINARY_SUBTYPE,
  mongoArray,
  mongoBool,
  mongoObject,
  mongoString,
  objectEntry,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from '../mongoValue';
import { refuse } from './scriptError';

/** No hexadecimal, octal (`010`) or `1_000`. */
const DECIMAL_LITERAL_RE = /^(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** What a name on its own stands for. */
const NAMED_VALUES: ReadonlyMap<string, MongoValue> = new Map<string, MongoValue>([
  ['undefined', { kind: 'undefined' }],
  ['NaN', doubleValue(NaN)],
  ['Infinity', doubleValue(Infinity)]
]);

export function readValue(node: Expression | SpreadElement): MongoValue {
  switch (node.type) {
    case 'Literal':
      return readLiteral(node);
    case 'ArrayExpression':
      return mongoArray(
        node.elements.map(item =>
          item ? readValue(item) : refuse(node, 'An array item is missing')
        )
      );
    case 'ObjectExpression':
      return readObject(node);
    case 'UnaryExpression':
      if (node.operator !== '-') break;
      return readNegative(node.argument);
    case 'Identifier': {
      const value = NAMED_VALUES.get(node.name);
      return value ?? refuse(node, `"${node.name}" is not a value. Variables are not supported.`);
    }
    case 'CallExpression':
    case 'NewExpression':
      return readConstructor(node);
    case 'TemplateLiteral':
      return refuse(node, 'Template strings are not supported. Use "…" or \'…\'.');
    default:
      break;
  }
  return refuse(node, 'Only values are allowed here: this text is read, not run as JavaScript.');
}

// ── Literals ──

function readLiteral(node: Literal): MongoValue {
  if (node.regex) {
    const { pattern, flags } = node.regex;
    return (
      regexValue(pattern, flags) ??
      refuse(node, `MongoDB does not support the regular expression flags "${flags}"`)
    );
  }
  if (typeof node.value === 'string') return mongoString(node.value);
  if (typeof node.value === 'boolean') return mongoBool(node.value);
  if (node.value === null) return MONGO_NULL;
  if (typeof node.value === 'number') return readNumber(node, false);
  return refuse(node, 'Write a 64-bit integer as NumberLong("…")');
}

function readNegative(argument: Expression): MongoValue {
  if (argument.type === 'Literal' && typeof argument.value === 'number') {
    return readNumber(argument, true);
  }
  if (argument.type === 'Identifier' && argument.name === 'Infinity') return doubleValue(-Infinity);
  return refuse(argument, 'A minus sign can only stand before a number');
}

/** The number's text with its sign, for the constructors that keep it exactly. */
function numberText(node: Expression | SpreadElement): string | undefined {
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    const text = numberText(node.argument);
    return text === undefined || text.startsWith('-') ? undefined : `-${text}`;
  }
  const isDecimal = node.type === 'Literal' && DECIMAL_LITERAL_RE.test(node.raw ?? '');
  return isDecimal ? node.raw : undefined;
}

/**
 * As in mongosh, a whole number is a 32-bit integer when it fits and a double when it does not. Unlike there, a point
 * or an exponent makes it a double (`1.0`), and a number that a double cannot hold exactly is refused.
 */
function readNumber(node: Literal, negative: boolean): MongoValue {
  const raw = node.raw ?? '';
  if (!DECIMAL_LITERAL_RE.test(raw)) return refuse(node, 'Write the number in decimal digits');
  const value = negative ? -Number(raw) : Number(raw);
  if (!Number.isFinite(value)) return refuse(node, 'The number is too large for a double');
  if (/[.eE]/.test(raw) || Object.is(value, -0)) return doubleValue(value);
  if (!Number.isSafeInteger(value)) {
    return refuse(node, 'A double cannot hold this number exactly. Use NumberLong("…").');
  }
  return intValue(String(value)) ?? doubleValue(value);
}

// ── Objects ──

export function readObject(node: ObjectExpression): MongoObject {
  const entries: MongoEntry[] = [];
  const names = new Set<string>();
  for (const property of node.properties) {
    if (property.type === 'SpreadElement') return refuse(property, 'Spread is not supported');
    const key = readKey(property);
    if (names.has(key)) return refuse(property.key, `The field "${key}" is there twice`);
    names.add(key);
    entries.push([key, readValue(property.value)]);
  }
  return mongoObject(entries);
}

function readKey(property: Property): string {
  const { key } = property;
  if (property.computed) return refuse(key, 'Computed field names are not supported');
  if (property.kind !== 'init' || property.method) {
    return refuse(property, 'Functions are not supported');
  }
  if (property.shorthand) return refuse(property, 'The field has no value');
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  if (key.type === 'Literal' && /^(?:0|[1-9]\d{0,14})$/.test(key.raw ?? '')) return key.raw ?? '';
  return refuse(key, 'Write the field name in quotes');
}

// ── Constructors ──

/** The arguments of one constructor call. */
interface Call {
  readonly node: CallExpression | NewExpression;
  readonly name: string;
  readonly args: readonly (Expression | SpreadElement)[];
}

function invalid(call: Call, expected: string): never {
  return refuse(call.node, `${call.name} takes ${expected}`);
}

function stringArgument(call: Call, at: number): string | undefined {
  const node = call.args[at];
  return node?.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined;
}

/** A small whole number written as a literal: a subtype or part of a timestamp. */
function wholeArgument(call: Call, at: number): number | undefined {
  const node = call.args[at];
  const text = node && numberText(node);
  return text !== undefined && /^\d{1,10}$/.test(text) ? Number(text) : undefined;
}

type Constructor = (call: Call) => MongoValue;

/** One argument, as text in quotes or a number, read by `parse`. */
function fromText(
  parse: (text: string) => MongoValue | undefined,
  expected: string,
  allowNumber: boolean
): Constructor {
  return call => {
    const [node] = call.args;
    const text = stringArgument(call, 0) ?? (allowNumber && node ? numberText(node) : undefined);
    const value = call.args.length === 1 && text !== undefined ? parse(text) : undefined;
    return value ?? invalid(call, expected);
  };
}

function constant(value: MongoValue): Constructor {
  return call => (call.args.length === 0 ? value : invalid(call, 'no arguments'));
}

function doubleOf(text: string): MongoValue | undefined {
  if (!/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$|^-?Infinity$|^NaN$/.test(text)) return undefined;
  return doubleValue(Number(text));
}

const int32 = fromText(intValue, 'a whole number from -2147483648 to 2147483647', true);
const long = fromText(longValue, 'a 64-bit whole number, best in quotes', true);
const decimal = fromText(decimalValue, 'a decimal number of at most 34 digits, in quotes', true);

const CONSTRUCTORS: ReadonlyMap<string, Constructor> = new Map<string, Constructor>([
  ['ObjectId', fromText(objectIdValue, '24 hexadecimal characters in quotes', false)],
  ['ISODate', call => readDate(call, true)],
  [
    'Date',
    call =>
      call.node.type === 'NewExpression'
        ? readDate(call, false)
        : // JavaScript, and so mongosh, makes a text of the current time of it, whatever its arguments.
          refuse(call.node, 'Date(…) without "new" is a text. Write new Date(…) or ISODate("…").')
  ],
  ['NumberInt', int32],
  ['Int32', int32],
  ['NumberLong', long],
  ['Long', long],
  ['NumberDecimal', decimal],
  ['Decimal128', decimal],
  ['Double', fromText(doubleOf, 'a number', true)],
  ['UUID', fromText(uuidValue, '32 hexadecimal digits in quotes, with dashes or without', false)],
  ['BinData', call => readBinary(call, 0, 1)],
  ['Binary.createFromBase64', call => readBinary(call, 1, 0)],
  ['Timestamp', readTimestamp],
  ['RegExp', readRegex],
  ['BSONRegExp', readRegex],
  ['Code', readCode],
  ['BSONSymbol', fromText(value => ({ kind: 'symbol', value }), 'a text in quotes', false)],
  ['DBRef', readDbRef],
  ['DBPointer', readDbPointer],
  ['MinKey', constant({ kind: 'minKey' })],
  ['MaxKey', constant({ kind: 'maxKey' })]
]);

function readConstructor(node: CallExpression | NewExpression): MongoValue {
  const name = calleeName(node.callee);
  const read = name === undefined ? undefined : CONSTRUCTORS.get(name);
  if (name === undefined || !read) {
    return refuse(
      node.callee,
      name ? `${name}(…) is not supported` : 'Only the known constructors can be called'
    );
  }
  return read({ node, name, args: node.arguments });
}

/** `Name` or `Name.member`, never computed. */
function calleeName(callee: CallExpression['callee']): string | undefined {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined;
  const { object, property } = callee;
  return object.type === 'Identifier' && property.type === 'Identifier'
    ? `${object.name}.${property.name}`
    : undefined;
}

const ISO_DATE_RE =
  /^(\d{4}|[+-]\d{6})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(Z|[+-]\d\d:?\d\d)?)?$/;

/**
 * `ISODate` reads a time without a zone as UTC. `Date` would read it in this computer's zone, so there it is refused.
 */
function readDate(call: Call, zoneOptional: boolean): MongoValue {
  if (call.args.length === 0) return { kind: 'date', ms: String(Date.now()) };
  const text = stringArgument(call, 0);
  if (call.args.length > 1) return invalid(call, 'one date in quotes');
  if (text !== undefined) {
    const match = ISO_DATE_RE.exec(text);
    if (match?.[4] && !match[8] && !zoneOptional) {
      return refuse(call.args[0], 'Add the time zone, such as "Z" for UTC');
    }
    const ms = match && isoMilliseconds(match);
    return (ms && dateValue(ms)) || invalid(call, 'a date such as "2026-01-31T10:00:00Z"');
  }
  const [argument] = call.args;
  // `ISODate($__timeFrom())` in a dashboard, whose macro is a date already.
  if (argument.type === 'CallExpression' || argument.type === 'NewExpression') {
    const inner = readConstructor(argument);
    if (inner.kind === 'date') return inner;
  }
  if (zoneOptional) return invalid(call, 'a date in quotes');
  const milliseconds = numberText(argument) ?? longText(argument);
  return (
    (milliseconds !== undefined && dateValue(milliseconds)) ||
    invalid(call, 'a date in quotes or whole milliseconds since 1970')
  );
}

/** The digits of `NumberLong("…")`, for dates a JavaScript `Date` cannot reach. */
function longText(node: Expression | SpreadElement): string | undefined {
  if (node.type !== 'CallExpression') return undefined;
  const value = readConstructor(node);
  return value.kind === 'long' ? value.text : undefined;
}

function isoMilliseconds(match: RegExpExecArray): string | undefined {
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(part => Number(part ?? 0));
  const fraction = Number((match[7] ?? '').slice(0, 3).padEnd(3, '0'));
  const date = new Date(0);
  // Not `Date.UTC`, which takes the years 0 to 99 for 1900 to 1999.
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, fraction);
  const rolledOver =
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second;
  if (rolledOver) return undefined;
  return String(date.getTime() - zoneOffsetMinutes(match[8]) * 60_000);
}

function zoneOffsetMinutes(zone: string | undefined): number {
  if (!zone || zone === 'Z') return 0;
  const minutes = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2));
  return zone.startsWith('-') ? -minutes : minutes;
}

function uuidValue(text: string): MongoValue | undefined {
  const hex = text.replaceAll('-', '');
  const wellFormed =
    /^[0-9a-f]{32}$/i.test(text) || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text);
  return wellFormed ? binaryValue(hexToBase64(hex), UUID_BINARY_SUBTYPE) : undefined;
}

function readBinary(call: Call, subtypeAt: number, dataAt: number): MongoValue {
  const subtype = wholeArgument(call, subtypeAt);
  const data = stringArgument(call, dataAt);
  const value =
    call.args.length === 2 && subtype !== undefined && data !== undefined
      ? binaryValue(data, subtype)
      : undefined;
  return value ?? invalid(call, 'a subtype from 0 to 255 and Base64 text');
}

/** `Timestamp(seconds, increment)` or `Timestamp({ t, i })`. */
function readTimestamp(call: Call): MongoValue {
  const expected = 'its seconds and increment: Timestamp({ t: 1767225600, i: 1 })';
  const [first] = call.args;
  if (call.args.length === 2) {
    const seconds = wholeArgument(call, 0);
    const increment = wholeArgument(call, 1);
    if (seconds === undefined || increment === undefined) return invalid(call, expected);
    return timestampValue(seconds, increment) ?? invalid(call, expected);
  }
  if (call.args.length !== 1 || first.type !== 'ObjectExpression') return invalid(call, expected);
  const parts = readObject(first);
  const [seconds, increment] = ['t', 'i'].map(name => wholeNumber(objectEntry(parts, name)));
  if (parts.entries.length !== 2 || seconds === undefined || increment === undefined) {
    return invalid(call, expected);
  }
  return timestampValue(seconds, increment) ?? invalid(call, expected);
}

/** The number a value stands for when it is whole and zero or more. */
export function wholeNumber(value: MongoValue | undefined): number | undefined {
  if (value?.kind !== 'int' && value?.kind !== 'long' && value?.kind !== 'double') return undefined;
  const number = Number(value.text);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

function readRegex(call: Call): MongoValue {
  const pattern = stringArgument(call, 0);
  const options = call.args.length > 1 ? stringArgument(call, 1) : '';
  const value =
    call.args.length <= 2 && pattern !== undefined && options !== undefined
      ? regexValue(pattern, options)
      : undefined;
  return value ?? invalid(call, 'a pattern and options from "imsux", both in quotes');
}

/** JavaScript text kept as data: nothing here runs it. */
function readCode(call: Call): MongoValue {
  const code = stringArgument(call, 0);
  const [, scope] = call.args;
  if (code === undefined || call.args.length > 2) return invalid(call, 'JavaScript text in quotes');
  if (!scope) return { kind: 'code', code };
  if (scope.type !== 'ObjectExpression') return invalid(call, 'an object as its scope');
  return { kind: 'code', code, scope: readObject(scope) };
}

function readDbRef(call: Call): MongoValue {
  const collection = stringArgument(call, 0);
  const database = stringArgument(call, 2);
  const [, id] = call.args;
  const extra = call.args.length > 3 || (call.args.length === 3 && database === undefined);
  if (collection === undefined || !id || extra) {
    return invalid(call, 'a collection name, an _id and, if needed, a database name');
  }
  const entries: MongoEntry[] = [
    ['$ref', mongoString(collection)],
    ['$id', readValue(id)]
  ];
  if (database !== undefined) entries.push(['$db', mongoString(database)]);
  return mongoObject(entries);
}

function readDbPointer(call: Call): MongoValue {
  const namespace = stringArgument(call, 0);
  const [, idNode] = call.args;
  const id = idNode && call.args.length === 2 ? readValue(idNode) : undefined;
  if (namespace === undefined || id?.kind !== 'objectId') {
    return invalid(call, 'a namespace and an ObjectId');
  }
  return { kind: 'dbPointer', namespace, hex: id.hex };
}
