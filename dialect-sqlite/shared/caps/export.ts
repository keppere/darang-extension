import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const sqliteForeignKeyGuard = {
  pre: 'PRAGMA foreign_keys = OFF;',
  post: 'PRAGMA foreign_keys = ON;'
};

export const sqliteExportCapabilities: CapsInput<'export'> = {
  // SQLITE_MAX_VARIABLE_NUMBER — 32766 on SQLite >= 3.32 (the build better-sqlite3 bundles).
  maxBindParameters: 32766,
  ddlTargetDialects: ['sqlite', 'd1'],
  // A SQLite "database" is a file — no `CREATE DATABASE` / `USE` in SQL.
  // Darang turns the keys on, and then a row needs the table it points at, which can come later in a dump.
  foreignKeyLoadGuard: sqliteForeignKeyGuard,
  // `sqlite_sequence`, which holds the last key of an AUTOINCREMENT table.
  identityStrategy: 'sequence-reset',
  supportsSchemaExport: true,
  supportsTabularImport: true
};
