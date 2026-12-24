// ──────────────────────────────────────────────
// resultJson.ts: a cell of the result grid as JSON with its structure, for the JSON view and the JSON exports. It is
// Extended JSON that keeps every type: a number is written plain only where a reader takes it for the type it has.
// ──────────────────────────────────────────────

import { RESERVED_KEYS, writeEjson } from './mongoEjson';
import { doubleValue, intValue, isoDateText } from './mongoScalars';
import type { MongoValue } from './mongoValue';
import { resultCellValue } from './resultRows';

const INDENT = '  ';

/**
 * The JSON of a cell, or undefined for one that is plain already. Over several lines when `indent` is given, which is
 * what the line it stands on starts with.
 */
export function resultCellJson(cell: unknown, type: string, indent?: string): string | undefined {
  const value = resultCellValue(cell, type);
  return value && valueJson(value, indent);
}

function valueJson(value: MongoValue, indent: string | undefined): string {
  switch (value.kind) {
    case 'object':
      // The escape for a reserved key only makes sense whole.
      if (value.entries.some(([key]) => RESERVED_KEYS.has(key))) return writeEjson(value);
      return list(
        '{}',
        value.entries.map(([key, field]) => inner => {
          const space = inner === undefined ? '' : ' ';
          return `${JSON.stringify(key)}:${space}${valueJson(field, inner)}`;
        }),
        indent
      );
    case 'array':
      return list(
        '[]',
        value.items.map(item => inner => valueJson(item, inner)),
        indent
      );
    case 'int':
      return value.text;
    case 'long':
      return intValue(value.text) ? writeEjson(value) : value.text;
    case 'double': {
      const number = Number(value.text);
      const plain = doubleValue(number);
      return Number.isFinite(number) && plain.kind === 'double' ? plain.text : writeEjson(value);
    }
    case 'date': {
      const iso = isoDateText(value.ms);
      return iso && /^\d{4}-/.test(iso) ? `{"$date":"${iso}"}` : writeEjson(value);
    }
    default:
      return writeEjson(value);
  }
}

function list(
  [open, close]: string,
  items: readonly ((indent: string | undefined) => string)[],
  indent: string | undefined
): string {
  if (indent === undefined || items.length === 0) {
    return `${open}${items.map(item => item(undefined)).join(',')}${close}`;
  }
  const inner = indent + INDENT;
  const lines = items.map(item => inner + item(inner));
  return `${open}\n${lines.join(',\n')}\n${indent}${close}`;
}
