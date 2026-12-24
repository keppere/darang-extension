// ──────────────────────────────────────────────
// mongoShellText.ts: a value as shell syntax. `parseShellValue` reads every text written here back to the same value.
//
// Where mongosh itself would lose the type, the text still follows our parser: `1.0` is a double here, while mongosh
// stores the integer 1, and `"__proto__"` is an ordinary key here.
// ──────────────────────────────────────────────

import { base64ByteLength, base64ToHex, isoDateText } from './mongoScalars';
import { UUID_BINARY_SUBTYPE, type MongoObject, type MongoValue } from './mongoValue';

const LINE_WIDTH = 80;
const INDENT = '  ';

const BARE_KEY_RE = /^[A-Za-z_$][\w$]*$/;
/** A pattern that a `/…/` literal gives back unchanged: every slash escaped, no line breaks. */
const REGEX_LITERAL_RE = /^(?:[^\\/\n\r\u2028\u2029]|\\[^\n\r\u2028\u2029])+$/;
const REGEX_LITERAL_OPTIONS_RE = /^[imsu]*$/;

/** One line. */
export function shellText(value: MongoValue): string {
  switch (value.kind) {
    case 'object': {
      const fields = value.entries.map(([key, field]) => `${shellKey(key)}: ${shellText(field)}`);
      return fields.length === 0 ? '{}' : `{ ${fields.join(', ')} }`;
    }
    case 'array':
      return `[${value.items.map(shellText).join(', ')}]`;
    case 'string':
      return JSON.stringify(value.value);
    case 'bool':
      return String(value.value);
    case 'null':
    case 'undefined':
      return value.kind;
    case 'minKey':
      return 'MinKey()';
    case 'maxKey':
      return 'MaxKey()';
    case 'int':
      return value.text;
    case 'double':
      return /^-?\d+$/.test(value.text) ? `${value.text}.0` : value.text;
    case 'long':
      return `NumberLong("${value.text}")`;
    case 'decimal':
      return `NumberDecimal("${value.text}")`;
    case 'date': {
      const iso = isoDateText(value.ms);
      return iso ? `ISODate("${iso}")` : `new Date(NumberLong("${value.ms}"))`;
    }
    case 'objectId':
      return `ObjectId("${value.hex}")`;
    case 'binary':
      return binaryText(value.base64, value.subtype);
    case 'regex':
      return regexText(value.pattern, value.options);
    case 'timestamp':
      return `Timestamp({ t: ${value.seconds}, i: ${value.increment} })`;
    case 'code': {
      const code = JSON.stringify(value.code);
      return value.scope ? `Code(${code}, ${shellText(value.scope)})` : `Code(${code})`;
    }
    case 'symbol':
      return `BSONSymbol(${JSON.stringify(value.value)})`;
    case 'dbPointer':
      return `DBPointer(${JSON.stringify(value.namespace)}, ObjectId("${value.hex}"))`;
    default:
      return value satisfies never;
  }
}

/** Broken over lines where one line would be too long. `indent` is what the following lines already start with. */
export function prettyShellText(value: MongoValue, indent = ''): string {
  const line = shellText(value);
  if (indent.length + line.length <= LINE_WIDTH) return line;
  const inner = indent + INDENT;
  if (value.kind === 'object' && value.entries.length > 0) {
    return `{\n${prettyFields(value, inner).join(',\n')}\n${indent}}`;
  }
  if (value.kind === 'array' && value.items.length > 0) {
    const items = value.items.map(item => inner + prettyShellText(item, inner));
    return `[\n${items.join(',\n')}\n${indent}]`;
  }
  return line;
}

function prettyFields(object: MongoObject, indent: string): string[] {
  return object.entries.map(
    ([key, value]) => `${indent}${shellKey(key)}: ${prettyShellText(value, indent)}`
  );
}

export function shellKey(key: string): string {
  return BARE_KEY_RE.test(key) && key !== '__proto__' ? key : JSON.stringify(key);
}

function binaryText(base64: string, subtype: number): string {
  if (subtype === UUID_BINARY_SUBTYPE && base64ByteLength(base64) === 16) {
    const hex = base64ToHex(base64);
    const groups = [0, 8, 12, 16, 20].map((start, at, all) => hex.slice(start, all[at + 1]));
    return `UUID("${groups.join('-')}")`;
  }
  return `BinData(${subtype}, "${base64}")`;
}

function regexText(pattern: string, options: string): string {
  if (
    REGEX_LITERAL_RE.test(pattern) &&
    REGEX_LITERAL_OPTIONS_RE.test(options) &&
    isJsRegex(pattern, options)
  ) {
    return `/${pattern}/${options}`;
  }
  return `BSONRegExp(${JSON.stringify(pattern)}, "${options}")`;
}

/** MongoDB's patterns are PCRE; one that JavaScript does not accept cannot be written as a literal. */
function isJsRegex(pattern: string, options: string): boolean {
  try {
    return new RegExp(pattern, options) instanceof RegExp;
  } catch {
    return false;
  }
}
