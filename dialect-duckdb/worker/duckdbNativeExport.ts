// ──────────────────────────────────────────────
// DuckDB's own file export: `COPY (…) TO 'file'` for a table, view or query, `EXPORT DATABASE` for a whole catalog.
// This builds the statement only (pure, so it is tested without a database). The paths and names are escaped here;
// nothing from the request is ever concatenated raw.
// ──────────────────────────────────────────────

import { isAbsolute } from 'path';
import type { NativeExportRequest, NativeExportFormat } from '@shared/types/export.types';
import { splitStatements } from '@host/shared/sql';
import { duckdbError } from '@ext/dialect-duckdb/shared';

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const lit = (text: string) => `'${text.replace(/'/g, "''")}'`;

const FORMATS: Record<NativeExportFormat, string> = {
  // zstd is smaller than the snappy default and every current reader supports it.
  parquet: 'FORMAT parquet, COMPRESSION zstd',
  csv: 'FORMAT csv, HEADER',
  json: 'FORMAT json, ARRAY true'
};

const DATABASE_FORMATS: NativeExportFormat[] = ['parquet', 'csv'];

/** The file extension a save dialog should suggest. */
export const NATIVE_EXPORT_EXTENSION: Record<NativeExportFormat, string> = {
  parquet: 'parquet',
  csv: 'csv',
  json: 'json'
};

export interface BuildNativeExportOptions {
  /** Column names whose types (e.g. HUGEINT/UHUGEINT) should be cast to VARCHAR for exact precision in Parquet. */
  hugeintColumns?: string[];
}

export interface NativeExportStatement {
  sql: string;
  /** Whether the statement writes a single file (its result is a row count) or a folder. */
  kind: 'file' | 'folder';
}

export function buildNativeExportStatement(
  req: NativeExportRequest,
  options?: BuildNativeExportOptions
): NativeExportStatement {
  if (!(req.format in FORMATS)) {
    throw duckdbError('DUCKDB_BAD_OPTION', `Unknown export format "${String(req.format)}".`);
  }
  if (
    typeof req.path !== 'string' ||
    !req.path ||
    req.path.includes('\0') ||
    !isAbsolute(req.path)
  ) {
    throw duckdbError('DUCKDB_BAD_OPTION', 'The export path must be an absolute path.');
  }

  const { source } = req;
  if (source.kind === 'database') {
    if (!DATABASE_FORMATS.includes(req.format)) {
      throw duckdbError('DUCKDB_BAD_OPTION', 'A database can be exported as Parquet or CSV.');
    }
    const format = req.format === 'parquet' ? 'FORMAT parquet, COMPRESSION zstd' : 'FORMAT csv';
    return {
      sql: `EXPORT DATABASE ${q(source.database)} TO ${lit(req.path)} (${format})`,
      kind: 'folder'
    };
  }

  let select: string;
  if (source.kind === 'table') {
    select = `SELECT * FROM ${q(source.database)}.${q(source.schema)}.${q(source.table)}`;
  } else {
    const statements = splitStatements(source.sql, 'duckdb').filter(s => s.trim());
    if (statements.length !== 1) {
      throw duckdbError('DUCKDB_BAD_OPTION', 'Export one query at a time.');
    }
    // COPY (…) takes a query; a trailing semicolon would land inside the parentheses.
    select = statements[0].trim().replace(/;\s*$/, '');
  }
  if (req.format === 'parquet' && options?.hugeintColumns && options.hugeintColumns.length > 0) {
    const replaces = options.hugeintColumns
      .map(col => `CAST(${q(col)} AS VARCHAR) AS ${q(col)}`)
      .join(', ');
    select = `SELECT * REPLACE (${replaces}) FROM (${select})`;
  }
  return { sql: `COPY (${select}) TO ${lit(req.path)} (${FORMATS[req.format]})`, kind: 'file' };
}
