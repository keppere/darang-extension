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

/** The columns of a JSON file with their types, for a file that must not be read with the types DuckDB guesses. */
export type JsonColumnTypes = Record<string, string>;

function jsonReader(path: string, columns?: JsonColumnTypes): string {
  if (!columns) return `read_json(${lit(path)})`;
  const types = Object.entries(columns).map(([name, type]) => `${q(name)}: ${lit(type)}`);
  return `read_json(${lit(path)}, columns = {${types.join(', ')}})`;
}

/** The column names and guessed types of a JSON file. */
export const describeJsonStatement = (path: string) => `DESCRIBE SELECT * FROM ${jsonReader(path)}`;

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

export function buildNativeImportStatement(
  req: NativeImportRequest,
  jsonColumns?: JsonColumnTypes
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
    reader = jsonReader(req.path, jsonColumns);
  } else {
    const delimiter = req.delimiter ?? (/\.tsv$/i.test(req.path) ? '\t' : undefined);
    if (delimiter !== undefined && [...delimiter].length !== 1) {
      throw duckdbError('DUCKDB_BAD_OPTION', 'The delimiter must be a single character.');
    }
    reader = `read_csv(${lit(req.path)}${delimiter === undefined ? '' : `, delim = ${lit(delimiter)}`})`;
  }

  const target = `${q(req.database)}.${q(req.schema)}.${q(req.table)}`;
  const sql =
    req.mode === 'create'
      ? `CREATE TABLE ${target} AS SELECT * FROM ${reader}`
      : `INSERT INTO ${target} BY NAME SELECT * FROM ${reader}`;
  return { sql, format };
}
