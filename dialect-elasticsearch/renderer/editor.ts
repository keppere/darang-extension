import type { DialectEditorUi } from '@host/renderer/dialects';
import { elasticsearchCompletionStrategy } from './completion';
import { elasticsearchKeywordCatalog } from './keywords';

export const elasticsearchEditorUi: DialectEditorUi = {
  keywords: elasticsearchKeywordCatalog,
  completion: elasticsearchCompletionStrategy
};
