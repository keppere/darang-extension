import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const d1ExportCapabilities: CapsInput<'export'> = {
  // Cloudflare D1 hard-caps a query at 100 bound parameters, regardless of the SQLite engine
  // underneath — bulk-INSERT batches must respect this or the transfer fails outright.
  ddlTargetDialects: ['d1', 'sqlite'],
  // D1 databases are account-level resources, not SQL-creatable.
  supportsSchemaExport: true,
  identityStrategy: 'sequence-reset'
};
