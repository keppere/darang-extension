import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// Object/key export is a v1 non-goal (DUMP/RESTORE is not portable across server versions).
// Exporting a console query result to CSV/JSON stays on in the renderer results grid.
export const redisExportCapabilities: CapsInput<'export'> = {
  maxBindParameters: 1000,
  ddlTargetDialects: ['redis']
};
