import { tableOf, textOfString } from '../replyTable';
import type { HttpRunData, RunRows } from './run.types';
import { MAX_ITERATIONS } from './runLimits';

export const MAX_DATA_BYTES = 10 * 1024 * 1024;
export const MAX_DATA_COLUMNS = 200;
/** Empty ones at the end of a line count for nothing, up to here. */
const MAX_CELLS_IN_LINE = 5000;
const PREVIEW_ROWS = 5;
const PREVIEW_CHARS = 200;

export type ParsedRows = { ok: true; data: RunRows } | { ok: false; message: string };

const failed = (message: string): ParsedRows => ({ ok: false, message });
const TOO_MANY_ROWS = failed(
  `The file has more than ${MAX_ITERATIONS.toLocaleString('en')} rows, which is the limit of a run. Split it into smaller files.`
);
const TOO_MANY_COLUMNS = failed(`The file has more than ${MAX_DATA_COLUMNS} columns.`);

interface CsvRecord {
  cells: string[];
  line: number;
}

type CsvRecords = { ok: true; records: CsvRecord[] } | { ok: false; message: string };

/** Cuts a CSV text into cells. Quoted cells may hold separators, line breaks and `""` for a quote. Empty lines count for nothing. */
function readCsvRecords(text: string, separator: string): CsvRecords {
  const records: CsvRecord[] = [];
  const special = new RegExp(`[${separator}\\r\\n]`, 'g');
  let cells: string[] = [];
  let position = 0;
  let line = 1;
  let recordLine = 1;
  let isBlank = true;
  while (position <= text.length) {
    let cell: string;
    if (text[position] === '"') {
      isBlank = false;
      const start = position + 1;
      let end = text.indexOf('"', start);
      while (end !== -1 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
      if (end === -1) {
        return { ok: false, message: `A quote that opens in line ${line} is never closed.` };
      }
      const quoted = text.slice(start, end);
      cell = quoted.replaceAll('""', '"');
      line += quoted.split('\n').length - 1;
      position = end + 1;
      if (position < text.length && ![separator, '\r', '\n'].includes(text[position])) {
        return { ok: false, message: `Line ${line} has text after a closing quote.` };
      }
    } else {
      special.lastIndex = position;
      const end = special.exec(text)?.index ?? text.length;
      cell = text.slice(position, end);
      position = end;
    }
    cells.push(cell);
    if (cells.length > MAX_CELLS_IN_LINE) {
      return { ok: false, message: `Line ${recordLine} has too many values.` };
    }
    if (text[position] === separator) {
      position++;
      continue;
    }
    const isEmptyLine = isBlank && cells.length === 1 && cell === '';
    if (!isEmptyLine) records.push({ cells, line: recordLine });
    // One more than a run takes, and the header.
    if (records.length > MAX_ITERATIONS + 1) break;
    cells = [];
    isBlank = true;
    if (position >= text.length) break;
    position += text.startsWith('\r\n', position) ? 2 : 1;
    line++;
    recordLine = line;
  }
  return { ok: true, records };
}

/** The separator the first line has most of, outside quotes. */
function separatorOf(text: string): string {
  const header = /^(?:"[^"]*"|[^"\r\n])*/.exec(text.trimStart())?.[0] ?? '';
  const bare = header.replace(/"[^"]*"/g, '');
  const count = (separator: string): number => bare.split(separator).length;
  return [',', ';', '\t'].reduce((best, next) => (count(next) > count(best) ? next : best));
}

function parseCsvRows(text: string): ParsedRows {
  const read = readCsvRecords(text, separatorOf(text));
  if (!read.ok) return read;
  const [header, ...records] = read.records;
  if (!header) return failed('The file is empty.');
  const columns = header.cells.map(name => name.trim());
  while (columns.length > 0 && columns.at(-1) === '') columns.pop();
  const unnamed = columns.indexOf('');
  if (columns.length === 0 || unnamed !== -1) {
    return failed(`Column ${Math.max(unnamed, 0) + 1} has no name in the first line.`);
  }
  if (columns.length > MAX_DATA_COLUMNS) return TOO_MANY_COLUMNS;
  const twice = columns.find((name, index) => columns.indexOf(name) !== index);
  if (twice !== undefined) return failed(`Two columns are called "${twice}".`);
  if (records.length === 0) return failed('The file has a first line with names, and no rows.');
  if (records.length > MAX_ITERATIONS) return TOO_MANY_ROWS;
  const rows: RunRows['rows'] = [];
  for (const { cells, line } of records) {
    if (cells.slice(columns.length).some(cell => cell !== '')) {
      return failed(
        `Line ${line} has ${cells.length} values, and the first line names ${columns.length} columns.`
      );
    }
    rows.push(columns.map((_, index) => cells[index]));
  }
  return { ok: true, data: { columns, rows } };
}

/** The text a JSON value stands for. Numbers keep every digit; `null` is no value. */
function textOfCell(written: string | undefined): string | undefined {
  if (written === undefined || written === 'null') return undefined;
  return written.startsWith('"') ? textOfString(written) : written;
}

function parseJsonRows(text: string): ParsedRows {
  const table = tableOf(text, '$');
  if (!table.ok && table.reason === 'not-json') return failed('The file is not valid JSON.');
  if (!table.ok || table.path !== '$') {
    return failed('The JSON must be a list of objects, one for each iteration.');
  }
  if (table.rowCount === 0) return failed('The list in the file is empty.');
  if (table.rowCount > MAX_ITERATIONS) return TOO_MANY_ROWS;
  if (table.columnCount > MAX_DATA_COLUMNS) return TOO_MANY_COLUMNS;
  if (table.rows.length < table.rowCount) {
    return failed('The file has too many values. Leave out columns, or split it.');
  }
  if (!table.lists.some(({ path, hasObjects }) => path === '$' && hasObjects)) {
    return failed('The JSON must be a list of objects, one for each iteration.');
  }
  return {
    ok: true,
    data: { columns: table.columns, rows: table.rows.map(row => row.map(textOfCell)) }
  };
}

/** Reads the rows of a CSV or JSON file, or says what is wrong with it. */
export function parseDataFile(name: string, text: string): ParsedRows {
  const content = text.replace(/^\uFEFF/, '');
  const isJson = /\.(?:json|jsonl|ndjson)$/i.test(name)
    ? true
    : /\.(?:csv|tsv)$/i.test(name)
      ? false
      : /^\s*[[{]/.test(content);
  return isJson ? parseJsonRows(content) : parseCsvRows(content);
}

/** What the window shows of rows before a run. */
export function dataPreview(dataId: string, name: string, { columns, rows }: RunRows): HttpRunData {
  const cut = (value: string | undefined): string | undefined =>
    value !== undefined && value.length > PREVIEW_CHARS
      ? `${value.slice(0, PREVIEW_CHARS)}…`
      : value;
  return {
    dataId,
    name,
    columns,
    rowCount: rows.length,
    firstRows: rows.slice(0, PREVIEW_ROWS).map(row => row.map(cut))
  };
}
