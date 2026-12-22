import type { DialectEditorUi } from '@host/renderer/dialects';
import { postgresCompletionStrategy } from './completion';
import { postgresKeywordCatalog } from './keywords';

export const postgresqlEditorUi: DialectEditorUi = {
  keywords: postgresKeywordCatalog,
  completion: postgresCompletionStrategy
};
