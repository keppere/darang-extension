import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// DuckDB is not yet a source or target of the SQL dump or a live transfer,
// so the exporter refuses it up front rather than failing partway. Its own file export is `nativeExport` below.
export const duckdbExportCapabilities: CapsInput<'export'> = {
  // Not measured yet. SQLite's 32766 is a conservative stand-in until Phase 5 finds the real limit.
  maxBindParameters: 32766,
  ddlTargetDialects: ['duckdb'],
  // A DuckDB "database" is a file (or an ATTACHed one): no `CREATE DATABASE` / `USE` in a dump.
  // DuckDB has no switch that relaxes foreign keys, so a load must be topologically ordered.
  // The engine's own writers: Parquet, CSV and JSON files, and EXPORT DATABASE to a folder (schema.sql, load.sql
  // and one file per table, which `IMPORT DATABASE` reads back). This is how DuckDB data leaves Darang until the
  // SQL dump lands.
  nativeExport: { tableFormats: ['parquet', 'csv', 'json'], databaseFormats: ['parquet', 'csv'] },
  // And the way back in: DuckDB infers the types and streams the file.
  nativeImport: { formats: ['csv', 'parquet', 'json'] }
};
