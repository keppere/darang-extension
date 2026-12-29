import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const sqliteExportCapabilities: CapsInput<'export'> = {
  // SQLITE_MAX_VARIABLE_NUMBER — 32766 on SQLite >= 3.32 (the build better-sqlite3 bundles).
  maxBindParameters: 32766,
  ddlTargetDialects: ['sqlite', 'd1'],
  // A SQLite "database" is a file — no `CREATE DATABASE` / `USE` in SQL.
  // FK enforcement is off by default in SQLite and out-of-order inserts inside the export's
  // transaction are fine, so no guard is emitted.
  // `sqlite_sequence`, which holds the last key of an AUTOINCREMENT table.
  identityStrategy: 'sequence-reset',
  supportsSchemaExport: true,
  supportsTabularImport: true
};
