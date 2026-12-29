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
  describeJsonStatement,
  detectImportFormat,
  wholeNumbersStatement,
  type JsonColumnTypes
} from './duckdbNativeImport';

const log = rootLog.child('duckdb');

/**
 * DuckDB takes a JSON number beyond 64 bits for a DOUBLE and rounds it. Such a column gets the HUGEINT type it has in the table,
 * and in a new table when it holds only whole numbers. The engine reads a fraction through a DOUBLE whatever the type. Undefined when the guessed types are right.
 */
async function exactJsonColumns(
  adapter: DuckDBAdapter,
  req: NativeImportRequest
): Promise<JsonColumnTypes | undefined> {
  const guessed = await adapter.metaRows<{ column_name: string; column_type: string }>(
    describeJsonStatement(req.path)
  );
  const rounded = guessed.filter(c => c.column_type === 'DOUBLE').map(c => c.column_name);
  if (rounded.length === 0) return undefined;
  const exact = new Map<string, string>();
  if (req.mode === 'append') {
    const columns = await adapter.getColumns(req.database, req.table, req.schema);
    for (const { name, type } of columns) {
      const source = rounded.find(column => column.toLowerCase() === name.toLowerCase());
      if (source && /^U?HUGEINT$/i.test(type)) exact.set(source, type);
    }
  } else {
    const [isWhole] = await adapter.metaRows<Record<string, boolean | null>>(
      wholeNumbersStatement(req.path, rounded)
    );
    for (const column of rounded) if (isWhole[column]) exact.set(column, 'HUGEINT');
  }
  if (exact.size === 0) return undefined;
  return Object.fromEntries(
    guessed.map(c => [c.column_name, exact.get(c.column_name) ?? c.column_type])
  );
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

    const isJson = (req.format ?? detectImportFormat(req.path)) === 'json';
    const jsonColumns = isJson
      ? await bestEffort(exactJsonColumns(this, req), 'find the numbers a JSON file has', log)
      : undefined;
    const statement = buildNativeImportStatement(req, jsonColumns);
    const result = await this.query(statement.sql, [], req.database);
    const columns = await this.getColumns(req.database, req.table, req.schema);
    const rows = result.affectedRows ?? 0;

    let warning: string | undefined;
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
