import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ViewPreviewArgs } from '@host/shared/dialects/viewEditor';

// Elasticsearch does not support SQL views, so this capability object is intentionally minimal.
function buildPreviewSql(_args: ViewPreviewArgs): string {
  return '';
}

export const elasticsearchViewEditorCapabilities: CapsInput<'viewEditor'> = {
  buildPreviewSql
};
