import type { DialectEditorUi } from '@host/renderer/dialects';
import { mssqlCompletionStrategy } from './completion';
import { mssqlKeywordCatalog } from './keywords';

export const mssqlEditorUi: DialectEditorUi = {
  keywords: mssqlKeywordCatalog,
  completion: mssqlCompletionStrategy
};
