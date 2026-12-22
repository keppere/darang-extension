// ──────────────────────────────────────────────
// DuckDBAdapter — native file export (see duckdbNativeExport.ts).
// A table, view or query is read on a read-only connection of its own, so the export can neither write to the
// database nor wait behind the user's open transaction; a database export runs on the user's connection.
// ──────────────────────────────────────────────

import type { NativeExportRequest, NativeExportResult } from '@shared/types/export.types';
import type { DuckDBAdapter } from './DuckDBAdapter';
import { duckdbError } from '@ext/dialect-duckdb/shared';
import { DUCKDB_INTERNAL_TRUSTED } from './DuckDBAdapter.query';
import { buildNativeExportStatement } from './duckdbNativeExport';
import { errorMessage } from '@shared/utils/errors';

export interface DuckDBAdapterExportMixin {
  exportNative(req: NativeExportRequest): Promise<NativeExportResult>;
}

export const duckdbAdapterExportMixin: DuckDBAdapterExportMixin = {
  async exportNative(this: DuckDBAdapter, req) {
    let hugeintColumns: string[] | undefined;
    if (req.format === 'parquet' && req.source.kind !== 'database') {
      try {
        const sourceSelect =
          req.source.kind === 'table'
            ? `SELECT * FROM "${req.source.database.replace(/"/g, '""')}"."${req.source.schema.replace(/"/g, '""')}"."${req.source.table.replace(/"/g, '""')}"`
            : req.source.sql.trim().replace(/;\s*$/, '');
        const described = await this.query(
          `DESCRIBE ${sourceSelect}`,
          [],
          req.source.database,
          undefined,
          undefined,
          'sql',
          undefined,
          { readOnly: true }
        );
        const huge = (described.rows as Array<{ column_name: string; column_type: string }>)
          .filter(r => r.column_type === 'HUGEINT' || r.column_type === 'UHUGEINT')
          .map(r => r.column_name);
        if (huge.length > 0) {
          hugeintColumns = huge;
        }
      } catch {
        // If DESCRIBE fails, let the statement build and run normally
      }
    }

    const statement = buildNativeExportStatement(req, { hugeintColumns });
    const database = req.source.database;
    try {
      const result = await this.query(
        statement.sql,
        [],
        database,
        undefined,
        undefined,
        'sql',
        undefined,
        statement.kind === 'file' ? { readOnly: true, [DUCKDB_INTERNAL_TRUSTED]: true } : undefined
      );
      if (statement.kind === 'folder') return { path: req.path };
      // COPY reports the rows it wrote as a changed-rows count.
      return {
        path: req.path,
        rows: result.affectedRows,
        convertedColumns: hugeintColumns && hugeintColumns.length > 0 ? hugeintColumns : undefined
      };
    } catch (err: unknown) {
      const msg = errorMessage(err);
      if (
        /self-referencing foreign key constraint/i.test(msg) &&
        !msg.includes('DuckDB cannot export a table that references itself')
      ) {
        const match =
          /table\s+["']*([^"'\s]+)["']*\s+has a self-referencing foreign key constraint/i.exec(msg);
        const table = match ? match[1] : 'table';
        throw duckdbError(
          'DUCKDB_EXPORT_SELF_FK',
          `DuckDB cannot export a table that references itself with a foreign key (${table}). Export the tables one by one with 'Export to file…', or drop that foreign key first.\n${msg}`
        );
      }
      throw err;
    }
  }
};
