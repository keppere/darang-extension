// ──────────────────────────────────────────────
// resultRows.ts: documents as rows of the result grid: one column per top-level field, `_id` first. A cell holds plain
// JavaScript where nothing is lost by it, and shell text (`ObjectId("…")`, `{ a: 1 }`) for every other type.
// ──────────────────────────────────────────────

import type { FieldInfo } from '@shared/types/query.types';
import { readValueText } from './mongoFilterText';
import {
  dateValue,
  decimalValue,
  doubleFromText,
  doubleValue,
  isoDateText,
  longValue
} from './mongoScalars';
import { shellText } from './mongoShellText';
import type { MongoObject, MongoValue, MongoValueKind } from './mongoValue';

/** Documents with ids or dates as field names would otherwise make one column each. */
export const MAX_RESULT_COLUMNS = 1_000;

/** Column types, by the names MongoDB gives them in `$type`. */
const TYPE_NAMES: Readonly<Record<MongoValueKind, string>> = {
  object: 'object',
  array: 'array',
  string: 'string',
  bool: 'bool',
  null: 'null',
  undefined: 'undefined',
  minKey: 'minKey',
  maxKey: 'maxKey',
  int: 'int',
  long: 'long',
  double: 'double',
  decimal: 'decimal',
  date: 'date',
  objectId: 'objectId',
  binary: 'binData',
  regex: 'regex',
  timestamp: 'timestamp',
  code: 'javascript',
  symbol: 'symbol',
  dbPointer: 'dbPointer'
};

export interface ResultRows {
  readonly fields: FieldInfo[];
  readonly rows: Record<string, unknown>[];
  /** Fields left out because there are more than `MAX_RESULT_COLUMNS`. */
  readonly omittedFields: number;
  /** Fields a document has more than once: its row shows the last value. */
  readonly repeatedFields: readonly string[];
}

type ColumnType = MongoValueKind | 'number' | 'mixed';

interface Column {
  readonly name: string;
  /** The one type of its values, `null` aside; `number` for several numeric ones, `mixed` for any others. */
  type?: ColumnType;
  /** Documents that have the field. */
  present: number;
}

export function documentRows(documents: readonly MongoObject[]): ResultRows {
  const all = columnsOf(documents);
  const columns = all.slice(0, MAX_RESULT_COLUMNS);
  const byName = new Map(columns.map(column => [column.name, column]));
  return {
    fields: columns.map(column => fieldInfo(column, documents.length)),
    rows: documents.map(document => rowOf(document, byName)),
    omittedFields: all.length - columns.length,
    repeatedFields: repeatedNames(documents)
  };
}

/** Top-level fields that a document has more than once, which BSON allows and a row cannot show. */
function repeatedNames(documents: readonly MongoObject[]): string[] {
  const repeated = new Set<string>();
  for (const { entries } of documents) {
    const seen = new Set<string>();
    for (const [name] of entries) {
      if (seen.has(name)) repeated.add(name);
      seen.add(name);
    }
  }
  return [...repeated];
}

function columnsOf(documents: readonly MongoObject[]): Column[] {
  const columns = new Map<string, Column>();
  for (const document of documents) {
    for (const [name, value] of new Map(document.entries)) {
      const column = columns.get(name) ?? { name, present: 0 };
      columns.set(name, column);
      column.present++;
      if (value.kind === 'null') continue;
      column.type = typeWith(column.type, value.kind);
    }
  }
  const id = columns.get('_id');
  return id
    ? [id, ...[...columns.values()].filter(column => column !== id)]
    : [...columns.values()];
}

const NUMERIC: ReadonlySet<ColumnType> = new Set(['int', 'long', 'double', 'decimal', 'number']);

function typeWith(type: ColumnType | undefined, kind: MongoValueKind): ColumnType {
  if (type === undefined || type === kind) return kind;
  return NUMERIC.has(type) && NUMERIC.has(kind) ? 'number' : 'mixed';
}

function fieldInfo({ name, type = 'null', present }: Column, documents: number): FieldInfo {
  return {
    name,
    type: type === 'mixed' || type === 'number' ? type : TYPE_NAMES[type],
    nullable: true,
    ...(type === 'mixed' ? { isMixed: true } : {}),
    ...(type === 'date' ? { temporal: 'instant' as const } : {}),
    ...(present < documents ? { sparse: true } : {})
  };
}

/** Only the fields the document has: its column is `sparse`, which tells one that is left out from a null. */
function rowOf(
  document: MongoObject,
  byName: ReadonlyMap<string, Column>
): Record<string, unknown> {
  const cells = new Map<string, unknown>();
  for (const [name, value] of document.entries) {
    const column = byName.get(name);
    if (column) cells.set(name, cellOf(value, column.type));
  }
  return Object.fromEntries(cells);
}

/** With the offset written out, exports keep the zone and the milliseconds. */
function instantText(ms: string): string | undefined {
  return isoDateText(ms)?.replace(/Z$/, '+00:00');
}

/** In a mixed column nothing but the cell itself tells its type, so only values that cannot be misread stay plain. */
function cellOf(value: MongoValue, columnType: ColumnType | undefined): unknown {
  const isMixed = columnType === 'mixed';
  switch (value.kind) {
    case 'null':
      return null;
    case 'string':
      return isMixed && resultCellValue(value.value, 'mixed') ? shellText(value) : value.value;
    case 'bool':
      return value.value;
    case 'int':
    case 'double': {
      const number = Number(value.text);
      return Number.isFinite(number) && !Object.is(number, -0) ? number : value.text;
    }
    case 'long': {
      const number = Number(value.text);
      if (Number.isSafeInteger(number)) return number;
      return isMixed ? shellText(value) : value.text;
    }
    case 'decimal': {
      const isPlain =
        !isMixed &&
        (columnType !== 'number' || resultCellValue(value.text, 'number')?.kind === 'decimal');
      return isPlain ? value.text : shellText(value);
    }
    case 'date':
      return (isMixed ? undefined : instantText(value.ms)) ?? shellText(value);
    default:
      return shellText(value);
  }
}

// ── Back to the value ──

/**
 * The value a cell of a column of type `type` stands for, or undefined for one that is plain JavaScript already. Where a
 * column holds several types, a whole number does not tell an int from a long or a double.
 */
export function resultCellValue(cell: unknown, type: string): MongoValue | undefined {
  if (typeof cell === 'number') {
    if (type === 'long') return longValue(String(cell));
    return type === 'double' ? doubleValue(cell) : undefined;
  }
  if (typeof cell !== 'string') return undefined;
  switch (type) {
    case 'string':
      return undefined;
    case 'long':
      return longValue(cell);
    case 'double':
      return doubleFromText(cell);
    case 'decimal':
      return decimalValue(cell);
    case 'number':
      return doubleText(cell) ?? longValue(cell) ?? decimalValue(cell) ?? shellValue(cell);
    case 'date':
      return dateValue(String(Date.parse(cell))) ?? shellValue(cell);
    case 'mixed':
      return doubleText(cell) ?? mixedValue(cell);
    default:
      return shellValue(cell);
  }
}

/** The doubles that are no JavaScript number in a cell. */
function doubleText(text: string): MongoValue | undefined {
  return /^(?:NaN|-?Infinity|-0\.0)$/.test(text) ? doubleFromText(text) : undefined;
}

/** How the shell text of anything but a plain number, true, false or null begins. */
const SHELL_TEXT_RE = /^(?:["{[/]|undefined$|new Date\(|[A-Za-z]+\()/;

function mixedValue(text: string): MongoValue | undefined {
  return SHELL_TEXT_RE.test(text) ? shellValue(text) : undefined;
}

function shellValue(text: string): MongoValue | undefined {
  const read = readValueText(text);
  return read.ok ? read.value : undefined;
}
