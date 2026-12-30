// ──────────────────────────────────────────────
// DuckDBAdapter — native file import (see duckdbNativeImport.ts).
// One statement, so a file that fails halfway (a row that does not fit the inferred or existing type) leaves the table
// exactly as it was.
// ──────────────────────────────────────────────

import { stat } from 'node:fs/promises';
import type { NativeImportRequest, NativeImportResult } from '@shared/types/import.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { duckdbError } from '@ext/dialect-duckdb/shared';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import {
  buildNativeImportStatement,
  decimalScalesStatement,
  describeStatement,
  detectImportFormat,
  roundedNumbersStatement,
  wholeNumbersStatement,
  type ColumnTypes
} from './duckdbNativeImport';

const log = rootLog.child('duckdb');

const isDecimal = (type: string) => /^DECIMAL\b/i.test(type);

/** Table types a JSON column is read as directly: through the guessed type a number is rounded, a date in text is rewritten, and a MAP or UNION is refused. */
const READ_AS_TABLE_TYPE = /^U?HUGEINT$|^VARCHAR$|\b(?:MAP|UNION)\s*\(/i;

interface FileColumns {
  /** Undefined when the guessed types are right. */
  types?: ColumnTypes;
  warning?: string;
}

/** The type of a column of the table, by the name a file has for it. */
type TableType = (column: string) => string | undefined;

async function roundingWarning(
  adapter: DuckDBAdapter,
  path: string,
  fractions: string[]
): Promise<string | undefined> {
  if (fractions.length === 0) return undefined;
  const [counts] = await adapter.metaRows<Record<string, number>>(
    roundedNumbersStatement(path, fractions)
  );
  const rounded = fractions.filter(name => Number(counts[name]) > 0);
  if (rounded.length === 0) return undefined;
  return `DuckDB reads about 15 digits of a number in a JSON file, so longer ones in ${rounded.join(', ')} were rounded. Import a CSV or Parquet file to keep every digit.`;
}

async function jsonColumns(
  adapter: DuckDBAdapter,
  { path }: NativeImportRequest,
  guessed: Map<string, string>,
  tableType: TableType | undefined
): Promise<FileColumns> {
  const doubles = [...guessed].filter(([, type]) => type === 'DOUBLE').map(([name]) => name);
  const exact = new Map<string, string>();
  let fractions: string[] = [];
  if (tableType) {
    for (const [name, type] of guessed) {
      const target = tableType(name);
      if (target && target !== type && READ_AS_TABLE_TYPE.test(target)) exact.set(name, target);
    }
    // The engine reads a fraction through a DOUBLE whatever the type.
    fractions = doubles.filter(name => isDecimal(tableType(name) ?? ''));
  } else if (doubles.length > 0) {
    const [isWhole] = await adapter.metaRows<Record<string, boolean | null>>(
      wholeNumbersStatement(path, doubles)
    );
    for (const name of doubles) if (isWhole[name]) exact.set(name, 'HUGEINT');
    fractions = doubles.filter(name => isWhole[name] === false);
  }
  const warning = await roundingWarning(adapter, path, fractions);
  if (exact.size === 0) return { warning };
  const types = Object.fromEntries(
    [...guessed].map(([name, type]) => [name, exact.get(name) ?? type])
  );
  return { types, warning };
}

/** Appending needs nothing here: the engine reads a CSV file with the types of the table. */
async function newCsvColumns(
  adapter: DuckDBAdapter,
  req: NativeImportRequest,
  guessed: Map<string, string>
): Promise<FileColumns> {
  const doubles = [...guessed].filter(([, type]) => type === 'DOUBLE').map(([name]) => name);
  if (doubles.length === 0) return {};
  const [scales] = await adapter.metaRows<Record<string, number | null>>(
    decimalScalesStatement(req, doubles)
  );
  const exact = doubles.filter(name => scales[name] !== null);
  if (exact.length === 0) return {};
  return { types: Object.fromEntries(exact.map(name => [name, `DECIMAL(38,${scales[name]})`])) };
}

/** The types that keep what the file holds, where the ones DuckDB guesses do not. */
async function fileColumns(
  adapter: DuckDBAdapter,
  req: NativeImportRequest,
  format: 'json' | 'csv'
): Promise<FileColumns> {
  if (format === 'csv' && req.mode === 'append') return {};
  const described = await adapter.metaRows<{ column_name: string; column_type: string }>(
    describeStatement(req, format)
  );
  const guessed = new Map(described.map(c => [c.column_name, c.column_type]));
  if (format === 'csv') return newCsvColumns(adapter, req, guessed);
  if (req.mode !== 'append') return jsonColumns(adapter, req, guessed, undefined);
  const columns = await adapter.getColumns(req.database, req.table, req.schema);
  const byName = new Map(columns.map(({ name, type }) => [name.toLowerCase(), type]));
  return jsonColumns(adapter, req, guessed, name => byName.get(name.toLowerCase()));
}

export interface DuckDBAdapterImportMixin {
  importNative(req: NativeImportRequest): Promise<NativeImportResult>;
}

export const duckdbAdapterImportMixin: DuckDBAdapterImportMixin = {
  async importNative(this: DuckDBAdapter, req) {
    try {
      const st = await stat(req.path);
      if (st.size === 0) {
        throw duckdbError('DUCKDB_BAD_OPTION', 'The file is empty.');
      }
    } catch (err: unknown) {
      if ((err as { code?: string }).code === 'DUCKDB_BAD_OPTION') throw err;
    }

    const format = req.format ?? detectImportFormat(req.path);
    const file =
      format === 'json' || format === 'csv'
        ? await bestEffort(fileColumns(this, req, format), 'find the types a file needs', log)
        : undefined;
    const statement = buildNativeImportStatement(req, file?.types);
    const result = await this.query(statement.sql, [], req.database);
    const columns = await this.getColumns(req.database, req.table, req.schema);
    const rows = result.affectedRows ?? 0;

    let warning = file?.warning;
    if (statement.format === 'csv') {
      try {
        const sniffRes = await this.metaRows<{
          Delimiter: string;
          HasHeader: boolean;
        }>(`SELECT Delimiter, HasHeader FROM sniff_csv(?)`, [req.path]);

        if (sniffRes.length > 0) {
          const { Delimiter, HasHeader } = sniffRes[0];
          const delim = req.delimiter ?? (Delimiter && Delimiter !== '(empty)' ? Delimiter : ',');
          const countQuery = `SELECT count(*) AS c FROM read_csv(?, auto_detect=false, columns={'c': 'VARCHAR'}, delim=?, null_padding=true, strict_mode=false, parallel=false)`;
          const countRes = await this.metaRows<{ c: number | string | bigint }>(countQuery, [
            req.path,
            delim
          ]);
          if (countRes.length > 0) {
            const totalRecords = Number(countRes[0].c);
            const dataRecords = HasHeader ? totalRecords - 1 : totalRecords;
            if (dataRecords > rows) {
              const missing = dataRecords - rows;
              warning = `${missing} rows in the file were not imported; the file may be malformed (rows with a different number of columns). Check it, or fix the file and import again.`;
            }
          }
        }
      } catch {
        // Never turn the import into a failure, never break atomicity.
      }
    }

    return {
      format: statement.format,
      rows,
      columns: columns.map(c => ({ name: c.name, type: c.type })),
      ...(warning ? { warning } : {})
    };
  }
};
