import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { TriggerPreviewArgs } from '@host/shared/dialects/triggerEditor';

// Elasticsearch has no triggers, so this capability object is intentionally minimal.
function buildPreviewSql(_args: TriggerPreviewArgs): string {
  return '';
}

export const elasticsearchTriggerEditorCapabilities: CapsInput<'triggerEditor'> = {
  bodyHelpText: 'Triggers are not supported for Elasticsearch.',
  buildPreviewSql
};
