import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const mysqlExportCapabilities: CapsInput<'export'> = {
  // No fixed placeholder cap in MySQL — packet-bound. Keep parity with Postgres's ceiling
  // so batches stay a sane size.
  maxBindParameters: 65535,
  ddlTargetDialects: ['mysql'],
  supportsDatabaseCreate: true,
  // `SHOW CREATE TABLE` keeps inline FK clauses and tables are emitted unordered, so a SQL
  // dump must relax FK enforcement while it loads. (Dump only — see the note in types.ts.)
  foreignKeyLoadGuard: {
    pre: 'SET FOREIGN_KEY_CHECKS=0;',
    post: 'SET FOREIGN_KEY_CHECKS=1;'
  },
  sessionPreamble: {
    pre: [
      'SET NAMES utf8mb4;',
      'SET @old_time_zone = @@time_zone;',
      "SET time_zone = '+00:00';",
      'SET @old_sql_mode = @@sql_mode;',
      "SET sql_mode = 'NO_AUTO_VALUE_ON_ZERO';"
    ],
    post: ['SET sql_mode = @old_sql_mode;', 'SET time_zone = @old_time_zone;']
  },
  maxInsertBytes: 4 * 1024 * 1024,
  supportsDefinerStrip: true,
  identityStrategy: 'auto-increment-reset',
  supportsSchemaExport: true,
  supportsBackup: true
};
