import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const postgresExportCapabilities: CapsInput<'export'> = {
  // PostgreSQL's Bind message carries the parameter count as an int16.
  maxBindParameters: 65535,
  ddlTargetDialects: ['postgresql'],
  supportsDatabaseCreate: true,
  // Postgres self-dumps don't emit FK constraints, so nothing to defer.
  identityStrategy: 'sequence-reset',
  supportsSchemaExport: true,
  supportsBackup: true
};
