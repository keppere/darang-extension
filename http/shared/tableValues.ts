import { SECRET_MASK } from './markedText';
import { textOfString, type ReplyRows, type TableCell } from './replyTable';

export type CellKind = 'text' | 'number' | 'boolean' | 'json';

/** What a cell holds. `value` of a number is its digits. */
export type CellValue =
  | { kind: 'null' }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'text' | 'number' | 'json'; value: string };

/** An item that lacks the key counts as null. */
export function valueOf(cell: TableCell): CellValue {
  if (cell === undefined || cell === 'null') return { kind: 'null' };
  if (cell === 'true' || cell === 'false') return { kind: 'boolean', value: cell === 'true' };
  if (cell.startsWith('"')) return { kind: 'text', value: textOfString(cell) };
  if (cell.startsWith('{') || cell.startsWith('[')) return { kind: 'json', value: cell };
  // A masked secret can stand where a number was.
  return { kind: isMasked(cell) ? 'text' : 'number', value: cell };
}

export const isMasked = (cell: TableCell): boolean => cell?.includes(SECRET_MASK) ?? false;

/** For a grid or a spreadsheet: a number only where a JavaScript number is written the same way. */
export function shownValue(cell: TableCell): string | number | boolean | null | undefined {
  if (cell === undefined) return undefined;
  const read = valueOf(cell);
  if (read.kind === 'null') return null;
  if (read.kind !== 'number') return read.value;
  const number = Number(read.value);
  return String(number) === read.value ? number : read.value;
}

/** The kinds of value in one column, nulls apart. */
export function kindsIn(rows: ReplyRows['rows'], column: number): Set<CellKind> {
  const kinds = new Set<CellKind>();
  for (const row of rows) {
    const { kind } = valueOf(row[column]);
    if (kind !== 'null') kinds.add(kind);
  }
  return kinds;
}

const STRING_OR_BARE_MASK = new RegExp(
  `"(?:[^"\\\\]|\\\\.)*"|[^\\s,:[\\]{}"]*${SECRET_MASK}[^\\s,:[\\]{}"]*`,
  'g'
);

/** A cell as JSON: a mask that stands where a number was is a text. */
const cellAsJson = (cell: string): string =>
  isMasked(cell)
    ? cell.replace(STRING_OR_BARE_MASK, part =>
        part.startsWith('"') ? part : JSON.stringify(part)
      )
    : cell;

/** The rows as JSON, or as JSON lines. Values are copied as they are written, so no digit and no nesting is lost. */
export function rowsAsJson({ columns, rows }: ReplyRows, format: 'json' | 'jsonl'): string {
  const names = columns.map(name => JSON.stringify(name));
  const lines = rows.map(row => {
    const fields = row.flatMap((cell, index) => {
      if (cell === undefined) return [];
      return [`${names[index]}: ${cellAsJson(cell)}`];
    });
    return `{${fields.join(', ')}}`;
  });
  if (format === 'jsonl') return lines.map(line => `${line}\n`).join('');
  return lines.length === 0 ? '[]\n' : `[\n  ${lines.join(',\n  ')}\n]\n`;
}

/** For a chart: a number is one, unless a JavaScript number would lose digits of a whole one, such as an id. */
export function chartValue(cell: TableCell): string | number | boolean | null | undefined {
  const shown = shownValue(cell);
  if (typeof shown !== 'string' || valueOf(cell).kind !== 'number') return shown;
  const number = Number(shown);
  const losesDigits = Number.isInteger(number) && !Number.isSafeInteger(number);
  return Number.isFinite(number) && !losesDigits ? number : shown;
}
