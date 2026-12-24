// ──────────────────────────────────────────────
// valueText.ts: how the Documents tab names a value's type and shows the value in little room. The time a preview takes
// depends on its length, not on the size of the value.
// ──────────────────────────────────────────────

import { isoDateText } from './mongoScalars';
import { shellKey, shellText } from './mongoShellText';
import {
  ENCRYPTED_BINARY_SUBTYPE,
  UUID_BINARY_SUBTYPE,
  type MongoValue,
  type MongoValueKind
} from './mongoValue';

const TYPE_LABELS: Readonly<Record<MongoValueKind, string>> = {
  object: 'object',
  array: 'array',
  string: 'string',
  bool: 'bool',
  null: 'null',
  undefined: 'undefined',
  minKey: 'MinKey',
  maxKey: 'MaxKey',
  int: 'int32',
  long: 'int64',
  double: 'double',
  decimal: 'decimal128',
  date: 'ISODate',
  objectId: 'ObjectId',
  binary: 'binary',
  regex: 'regex',
  timestamp: 'timestamp',
  code: 'code',
  symbol: 'symbol',
  dbPointer: 'DBPointer'
};

export function typeLabel(value: MongoValue): string {
  if (value.kind === 'binary' && value.subtype === UUID_BINARY_SUBTYPE) return 'UUID';
  if (value.kind === 'binary' && value.subtype === ENCRYPTED_BINARY_SUBTYPE) return 'encrypted';
  return kindLabel(value.kind);
}

export function kindLabel(kind: MongoValueKind): string {
  return TYPE_LABELS[kind];
}

export function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** The value on one line in shell syntax, cut off after about `max` characters. */
export function previewText(value: MongoValue, max = 120): string {
  switch (value.kind) {
    case 'object': {
      const { entries } = value;
      if (entries.length === 0) return '{}';
      const fields = previewList(entries.length, max, (at, room) => {
        const [key, field] = entries[at];
        return `${clipText(shellKey(key), room)}: ${previewText(field, room)}`;
      });
      return `{ ${fields} }`;
    }
    case 'array': {
      const { items } = value;
      return `[${previewList(items.length, max, (at, room) => previewText(items[at], room))}]`;
    }
    case 'string':
      return value.value.length > max
        ? `${JSON.stringify(value.value.slice(0, max))}…`
        : JSON.stringify(value.value);
    default:
      return clipText(shellText(value), max);
  }
}

function previewList(
  count: number,
  max: number,
  itemText: (at: number, room: number) => string
): string {
  const parts: string[] = [];
  let used = 0;
  for (let at = 0; at < count; at++) {
    if (used >= max) {
      parts.push('…');
      break;
    }
    const text = itemText(at, max - used);
    parts.push(text);
    used += text.length + 2;
  }
  return parts.join(', ');
}

/**
 * A value as a table cell. The column says the type, so scalars go without their constructor. An empty string is
 * written out, because an empty cell means the field is missing.
 */
export function cellText(value: MongoValue): string | null {
  switch (value.kind) {
    case 'null':
      return null;
    case 'string':
      return value.value === '' ? '""' : value.value;
    case 'int':
    case 'long':
    case 'double':
    case 'decimal':
      return value.text;
    case 'objectId':
      return value.hex;
    case 'date':
      return isoDateText(value.ms) ?? shellText(value);
    default:
      return previewText(value);
  }
}
