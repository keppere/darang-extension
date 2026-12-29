import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// SQL Server export capabilities: 2100 RPC bind parameters cap (capped at 2000 for headroom),
// 1000-row multi-row INSERT VALUES limit, self-target DDL only, and deferred FKs (foreignKeyLoadGuard: null).
export const mssqlExportCapabilities: CapsInput<'export'> = {
  // SQL Server allows up to 2100 parameters per RPC call; keep headroom.
  maxBindParameters: 2000,
  // SQL Server allows at most 1000 rows per multi-row INSERT statement.
  maxRowsPerInsert: 1000,
  ddlTargetDialects: ['mssql'],
  supportsDatabaseCreate: true,
  // `sqlcmd` has them off, and then refuses filtered indexes, indexed views and computed columns.
  sessionPreamble: { pre: ['SET ANSI_NULLS ON;', 'SET QUOTED_IDENTIFIER ON;'], post: [] },
  identityStrategy: 'identity-insert',
  supportsSchemaExport: true
};
