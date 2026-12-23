import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const redisViewEditorCapabilities: CapsInput<'viewEditor'> = {
  buildPreviewSql: () => ''
};
