import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { TriggerPreviewArgs } from '@host/shared/dialects/triggerEditor';

// DuckDB has no triggers, so this capability object is intentionally minimal.
function buildPreviewSql(_args: TriggerPreviewArgs): string {
  return '';
}

export const duckdbTriggerEditorCapabilities: CapsInput<'triggerEditor'> = {
  bodyHelpText: 'Triggers are not supported for DuckDB.',
  buildPreviewSql
};
