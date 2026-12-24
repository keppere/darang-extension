// ──────────────────────────────────────────────
// csvColumns.ts: CSV cells as BSON values and back. A column has one type; its name may be a dotted path, which makes
// nested documents on the way in and picks a nested value on the way out.
// ──────────────────────────────────────────────

import { EjsonError } from '../mongoEjson';
import {
  decimalValue,
  doubleFromText,
  intValue,
  isoDateText,
  longValue,
  objectIdValue
} from '../mongoScalars';
import {
  MONGO_NULL,
  mongoBool,
  mongoObject,
  mongoString,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from '../mongoValue';
import { clipText } from '../valueText';
import { isoDateValue, readFileValue, writeRelaxedEjson } from './fileEjson';

// ── Export: a value as a cell ──

function namedField(object: MongoObject, names: readonly string[]): MongoValue | undefined {
  // The longest name first, for a field whose own name has a dot.
  for (let length = names.length; length > 0; length--) {
    const name = names.slice(0, length).join('.');
    const field = object.entries.find(([key]) => key === name)?.[1];
    const found = field && valueAt(field, names.slice(length));
    if (found) return found;
  }
  return undefined;
}

function valueAt(value: MongoValue, names: readonly string[]): MongoValue | undefined {
  if (names.length === 0) return value;
  if (value.kind === 'object') return namedField(value, names);
  if (value.kind !== 'array' || !/^\d+$/.test(names[0])) return undefined;
  const item = value.items[Number(names[0])];
  return item && valueAt(item, names.slice(1));
}

/** The value at a dotted path; a number in it is a place in an array. */
export function fieldAt(document: MongoObject, path: string): MongoValue | undefined {
  return valueAt(document, path.split('.'));
}

/** Plain text for a simple value, relaxed Extended JSON for anything else; empty for null and for a missing field. */
export function csvCellText(value: MongoValue | undefined): string {
  if (!value) return '';
  switch (value.kind) {
    case 'null':
    case 'undefined':
      return '';
    case 'string':
    case 'symbol':
      return value.value;
    case 'bool':
      return String(value.value);
    case 'int':
    case 'long':
    case 'double':
    case 'decimal':
      return value.text;
    case 'date':
      return isoDateText(value.ms) ?? writeRelaxedEjson(value);
    case 'objectId':
      return value.hex;
    default:
      return writeRelaxedEjson(value);
  }
}

// ── Import: a cell as a value ──

export const CSV_TYPES = [
  'string',
  'int',
  'long',
  'double',
  'decimal',
  'bool',
  'date',
  'objectId',
  'json',
  'skip'
] as const;

export type CsvType = (typeof CSV_TYPES)[number];

export interface CsvColumn {
  readonly name: string;
  readonly type: CsvType;
}

/** What an empty cell becomes: no field, null, or empty text. */
export const EMPTY_CELLS = ['omit', 'null', 'text'] as const;
export type EmptyCells = (typeof EMPTY_CELLS)[number];

type ValueType = Exclude<CsvType, 'skip'>;

function jsonCell(text: string): MongoValue | undefined {
  try {
    return readFileValue(text);
  } catch (err) {
    if (err instanceof EjsonError) return undefined;
    throw err;
  }
}

/** `007` and `+7` are numbers in a spreadsheet; the user chose the type, so the zeros are not missed. */
const wholeNumberText = (text: string) => text.trim().replace(/^\+?(-?)0*(?=\d)/, '$1');

const CELL_READERS: Readonly<Record<ValueType, (text: string) => MongoValue | undefined>> = {
  string: mongoString,
  int: text => intValue(wholeNumberText(text)),
  long: text => longValue(wholeNumberText(text)),
  double: text => doubleFromText(text.trim()),
  decimal: text => decimalValue(text.trim()),
  bool: text => {
    const word = text.trim().toLowerCase();
    return word === 'true' || word === 'false' ? mongoBool(word === 'true') : undefined;
  },
  date: text => isoDateValue(text.trim()),
  objectId: text => objectIdValue(text.trim()),
  json: jsonCell
};

const EXPECTED: Readonly<Record<ValueType, string>> = {
  string: 'text',
  int: 'a whole number of 32 bits',
  long: 'a whole number of 64 bits',
  double: 'a number',
  decimal: 'a decimal number',
  bool: 'true or false',
  date: 'a date such as 2026-01-31T12:00:00Z',
  objectId: 'an ObjectId (24 hexadecimal digits)',
  json: 'JSON'
};

const NUMBER_TYPES: ReadonlySet<ValueType> = new Set(['int', 'long', 'double']);

/** Tried in this order; a number with a leading zero is text, since the zero would be lost. */
const GUESSES: readonly ValueType[] = ['bool', 'int', 'long', 'double', 'date', 'objectId'];

function looksLike(type: ValueType, text: string): boolean {
  if (NUMBER_TYPES.has(type) && !/^\s*-?(?:0(?!\d)|[1-9]|\.)/.test(text)) return false;
  return CELL_READERS[type](text) !== undefined;
}

/** The type that fits every cell seen; text when none does or all are empty. */
export function guessCsvType(cells: readonly string[]): CsvType {
  const filled = cells.filter(cell => cell.trim() !== '');
  if (filled.length === 0) return 'string';
  const guess = GUESSES.find(type => filled.every(cell => looksLike(type, cell)));
  if (guess) return guess;
  const isJson = filled.every(cell => /^\s*[{[]/.test(cell) && jsonCell(cell) !== undefined);
  return isJson ? 'json' : 'string';
}

/** Why documents cannot be made with these column names; undefined when they can. */
export function csvColumnsProblem(columns: readonly CsvColumn[]): string | undefined {
  const used = columns.filter(column => column.type !== 'skip');
  if (used.length === 0) return 'Every column is left out, so there is nothing to import.';
  const paths = new Set<string>();
  for (const { name } of used) {
    if (name === '') return `Column ${columns.findIndex(c => c.name === '') + 1} has no name.`;
    if (name.split('.').includes('')) {
      return `"${name}" is not a field path: a name is missing next to a dot.`;
    }
    if (paths.has(name)) return `Two columns are named "${name}".`;
    paths.add(name);
  }
  for (const path of paths) {
    const names = path.split('.');
    for (let length = 1; length < names.length; length++) {
      const outer = names.slice(0, length).join('.');
      if (paths.has(outer)) {
        return `"${outer}" cannot hold a value and also the field "${path}". Leave one of the two out.`;
      }
    }
  }
  return undefined;
}

interface Branch {
  readonly name: string;
  readonly fields: (Branch | MongoEntry)[];
}

const isBranch = (field: Branch | MongoEntry): field is Branch => 'fields' in field;

function put(fields: (Branch | MongoEntry)[], names: readonly string[], value: MongoValue): void {
  const [name, ...rest] = names;
  if (rest.length === 0) {
    fields.push([name, value]);
    return;
  }
  let branch = fields.filter(isBranch).find(field => field.name === name);
  if (!branch) {
    branch = { name, fields: [] };
    fields.push(branch);
  }
  put(branch.fields, rest, value);
}

function toObject(fields: readonly (Branch | MongoEntry)[]): MongoObject {
  return mongoObject(
    fields.map(field => (isBranch(field) ? [field.name, toObject(field.fields)] : field))
  );
}

export type CsvDocument =
  | { readonly ok: true; readonly document: MongoObject }
  | { readonly ok: false; readonly problem: string };

export function csvDocument(
  cells: readonly string[],
  columns: readonly CsvColumn[],
  emptyCells: EmptyCells
): CsvDocument {
  if (cells.length !== columns.length) {
    const problem = `It has ${cells.length} ${cells.length === 1 ? 'cell' : 'cells'} instead of ${columns.length}.`;
    return { ok: false, problem };
  }
  const fields: (Branch | MongoEntry)[] = [];
  for (const [at, { name, type }] of columns.entries()) {
    if (type === 'skip') continue;
    const cell = cells[at];
    if (cell === '') {
      if (emptyCells !== 'omit') {
        put(fields, name.split('.'), emptyCells === 'null' ? MONGO_NULL : mongoString(''));
      }
      continue;
    }
    const value = CELL_READERS[type](cell);
    if (!value) {
      const problem = `"${name}" should be ${EXPECTED[type]}, not "${clipText(cell, 60)}".`;
      return { ok: false, problem };
    }
    put(fields, name.split('.'), value);
  }
  return { ok: true, document: toObject(fields) };
}
