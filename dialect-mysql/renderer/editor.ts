import type { DialectEditorUi } from '@host/renderer/dialects';
import { mysqlCompletionStrategy } from './completion';
import { mysqlKeywordCatalog } from './keywords';

export const mysqlEditorUi: DialectEditorUi = {
  keywords: mysqlKeywordCatalog,
  completion: mysqlCompletionStrategy
};
