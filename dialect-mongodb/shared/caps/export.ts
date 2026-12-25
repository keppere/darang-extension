import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// SQL dumps, backup and tabular import are off. A query result can still be saved from the grid.
export const mongoExportCapabilities: CapsInput<'export'> = {
  ddlTargetDialects: ['mongodb'],
  supportsDatabaseDrop: true
};
