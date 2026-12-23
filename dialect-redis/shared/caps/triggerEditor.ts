import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const redisTriggerEditorCapabilities: CapsInput<'triggerEditor'> = {
  bodyHelpText: 'Triggers are not supported for Redis.',
  buildPreviewSql: () => ''
};
