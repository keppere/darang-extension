import type { DialectEditorUi } from '@host/renderer/dialects';
import { sqliteCompletionStrategy } from './completion';
import { sqliteKeywordCatalog } from './keywords';

export const sqliteEditorUi: DialectEditorUi = {
  keywords: sqliteKeywordCatalog,
  completion: sqliteCompletionStrategy
};
