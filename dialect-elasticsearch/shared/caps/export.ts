import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// Elasticsearch export capabilities. Schema DDL export is not supported for Elasticsearch;
// results export reuses generic query result export.
export const elasticsearchExportCapabilities: CapsInput<'export'> = {
  maxBindParameters: 1000,
  ddlTargetDialects: ['elasticsearch']
};
