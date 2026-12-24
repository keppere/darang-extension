import type { DialectEditorUi } from '@host/renderer/dialects';
import { noEnumValues, noopPrewarm } from '@host/renderer/sqlCompletion';

export const mongoEditorUi: DialectEditorUi = {
  keywords: { dialect: 'mongodb', keywords: [], types: [], phrases: [], functions: [] },
  completion: {
    dialect: 'mongodb',
    resolveEnumValues: noEnumValues,
    prewarmCaches: noopPrewarm
  }
};
