// ──────────────────────────────────────────────
// DuckDB reading a data file itself: `CREATE TABLE … AS SELECT * FROM read_csv(…)` or `INSERT … BY NAME SELECT …`.
// Pure (tested without a database). The path, the names and the delimiter are escaped or validated here; nothing from
// the request is concatenated raw.
// ──────────────────────────────────────────────

import { isAbsolute } from 'path';
import type { NativeImportFormat, NativeImportRequest } from '@shared/types/import.types';
import { duckdbError } from '@ext/dialect-duckdb/shared';

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const lit = (text: string) => `'${text.replace(/'/g, "''")}'`;

const EXTENSIONS: Record<string, NativeImportFormat> = {
  csv: 'csv',
  tsv: 'csv',
  txt: 'csv',
  parquet: 'parquet',
  pq: 'parquet',
  json: 'json',
  jsonl: 'json',
  ndjson: 'json'
};

/** The format a file name implies, or null for an extension nobody should guess at. */
export function detectImportFormat(path: string): NativeImportFormat | null {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return (ext && EXTENSIONS[ext]) || null;
}

export interface NativeImportStatement {
  sql: string;
  format: NativeImportFormat;
}

/** Quote-aware record count query for CSV files (quoted newlines count once). */
export function buildRecordCountStatement(path: string, delimiter?: string): string {
  const delim = delimiter !== undefined ? lit(delimiter) : "','";
  return `SELECT count(*) AS c FROM read_csv(${lit(path)}, auto_detect=false, columns={'c': 'VARCHAR'}, delim=${delim}, null_padding=true, strict_mode=false, parallel=false)`;
}

/** Types for the columns of a file, where the ones DuckDB guesses would change a value. */
export type ColumnTypes = Record<string, string>;

function typeList(types: ColumnTypes): string {
  return Object.entries(types)
    .map(([name, type]) => `${q(name)}: ${lit(type)}`)
    .join(', ');
}

/** With `types` it names every column of the file: a column left out is not read. */
function jsonReader(path: string, types?: ColumnTypes): string {
  return types
    ? `read_json(${lit(path)}, columns = {${typeList(types)}})`
    : `read_json(${lit(path)})`;
}

/** With `types` it names some columns; DuckDB guesses the rest. */
function csvReader({ path, delimiter }: NativeImportRequest, types?: ColumnTypes): string {
  const delim = delimiter ?? (/\.tsv$/i.test(path) ? '\t' : undefined);
  if (delim !== undefined && [...delim].length !== 1) {
    throw duckdbError('DUCKDB_BAD_OPTION', 'The delimiter must be a single character.');
  }
  const options = [
    ...(delim === undefined ? [] : [`delim = ${lit(delim)}`]),
    ...(types ? [`types = {${typeList(types)}}`] : [])
  ];
  return `read_csv(${[lit(path), ...options].join(', ')})`;
}

/** The column names and guessed types of a JSON or CSV file. */
export function describeStatement(req: NativeImportRequest, format: 'json' | 'csv'): string {
  return `DESCRIBE SELECT * FROM ${format === 'json' ? jsonReader(req.path) : csvReader(req)}`;
}

/** Whether each column has only whole numbers that a HUGEINT holds, in one row of booleans. */
export function wholeNumbersStatement(path: string, columns: string[]): string {
  const checks = columns.map(name => {
    const text = `${q(name)}::VARCHAR`;
    // A value that is no HUGEINT casts to NULL, which `bool_and` would pass over.
    return `bool_and(coalesce(TRY_CAST(${text} AS HUGEINT)::VARCHAR = ${text}, ${text} IS NULL)) AS ${q(name)}`;
  });
  const types = Object.fromEntries(columns.map(name => [name, 'JSON']));
  return `SELECT ${checks.join(', ')} FROM ${jsonReader(path, types)}`;
}

/** The digits a DOUBLE holds of any decimal number. */
const DOUBLE_DIGITS = 15;

/**
 * How many numbers of each column a DOUBLE does not hold in full, in one row. They are read from the text of the file:
 * every type of `read_json`, JSON and VARCHAR too, gives the rounded number.
 */
export function roundedNumbersStatement(path: string, columns: string[]): string {
  const digits = (number: string) =>
    `trim(regexp_replace(split_part(lower(${number}), 'e', 1), '[^0-9]', '', 'g'), '0')`;
  const isRounded =
    `length(${digits('n')}) > ${DOUBLE_DIGITS} ` +
    `AND ${digits('TRY_CAST(n AS DOUBLE)::VARCHAR')} <> ${digits('n')}`;
  const counts = columns.map(name => {
    const key = JSON.stringify(name).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    const written = lit(`${key}\\s*:\\s*(-?[0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)`);
    return (
      `count(*) FILTER (len(list_filter(regexp_extract_all(json, ${written}, 1), ` +
      `lambda n: ${isRounded})) > 0) AS ${q(name)}`
    );
  });
  return `SELECT ${counts.join(', ')} FROM read_json_objects(${lit(path)}, format = 'auto')`;
}

/** For each column of a CSV file the scale of a DECIMAL that keeps digits a DOUBLE would lose, or null when none are lost or no DECIMAL holds them. */
export function decimalScalesStatement(req: NativeImportRequest, columns: string[]): string {
  const scales = columns.map(name => {
    const text = q(name);
    const whole = `max(length(ltrim(split_part(${text}, '.', 1), '-0')))`;
    const scale = `max(length(split_part(${text}, '.', 2)))`;
    const isLost =
      `length(ltrim(replace(${text}, '.', ''), '-0')) > ${DOUBLE_DIGITS} ` +
      `AND TRY_CAST(${text} AS DOUBLE)::VARCHAR <> ${text}`;
    return (
      `CASE WHEN bool_and(regexp_full_match(${text}, '-?[0-9]+(\\.[0-9]+)?')) AND bool_or(${isLost}) ` +
      `AND ${whole} + ${scale} <= 38 THEN ${scale} END AS ${text}`
    );
  });
  const types = Object.fromEntries(columns.map(name => [name, 'VARCHAR']));
  return `SELECT ${scales.join(', ')} FROM ${csvReader(req, types)}`;
}

export function buildNativeImportStatement(
  req: NativeImportRequest,
  types?: ColumnTypes
): NativeImportStatement {
  if (
    typeof req.path !== 'string' ||
    !req.path ||
    req.path.includes('\0') ||
    !isAbsolute(req.path)
  ) {
    throw duckdbError('DUCKDB_BAD_OPTION', 'The file path must be an absolute path.');
  }
  if (typeof req.table !== 'string' || !req.table.trim() || req.table.includes('\0')) {
    throw duckdbError('DUCKDB_BAD_OPTION', 'The table needs a name.');
  }
  if (req.mode !== 'create' && req.mode !== 'append') {
    throw duckdbError('DUCKDB_BAD_OPTION', `Unknown import mode "${String(req.mode)}".`);
  }
  const format = req.format ?? detectImportFormat(req.path);
  if (!format) {
    throw duckdbError(
      'DUCKDB_BAD_OPTION',
      'Cannot tell the file type from its name. Use .csv, .tsv, .txt, .parquet, .json, .jsonl or .ndjson.'
    );
  }

  let reader: string;
  if (format === 'parquet') {
    reader = `read_parquet(${lit(req.path)})`;
  } else if (format === 'json') {
    reader = jsonReader(req.path, types);
  } else {
    reader = csvReader(req, types);
  }

  const target = `${q(req.database)}.${q(req.schema)}.${q(req.table)}`;
  const sql =
    req.mode === 'create'
      ? `CREATE TABLE ${target} AS SELECT * FROM ${reader}`
      : `INSERT INTO ${target} BY NAME SELECT * FROM ${reader}`;
  return { sql, format };
}
