import type { ExportCapabilities } from '../export';

export const defaultExportCapabilities: ExportCapabilities = {
  maxBindParameters: 100,
  maxRowsPerInsert: null,
  ddlTargetDialects: ['ansi'],
  supportsDatabaseCreate: false,
  supportsDatabaseDrop: false,
  foreignKeyLoadGuard: null,
  sessionPreamble: null,
  maxInsertBytes: null,
  maxStatementBytes: null,
  supportsDefinerStrip: false,
  identityStrategy: 'none',
  supportsSchemaExport: false,
  supportsBackup: false,
  supportsTabularImport: false
};
