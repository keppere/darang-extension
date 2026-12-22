// ──────────────────────────────────────────────
// DuckDBAdapter — native file import (see duckdbNativeImport.ts).
// One statement, so a file that fails halfway (a row that does not fit the inferred or existing type) leaves the table
// exactly as it was.
// ──────────────────────────────────────────────

import { stat } from 'node:fs/promises';
import type { NativeImportRequest, NativeImportResult } from '@shared/types/import.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { duckdbError } from '@ext/dialect-duckdb/shared';
import { buildNativeImportStatement } from './duckdbNativeImport';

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

    const statement = buildNativeImportStatement(req);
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
