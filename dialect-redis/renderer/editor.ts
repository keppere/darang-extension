import type { DialectEditorUi } from '@host/renderer/dialects';
import { redisCompletionStrategy } from './completion';
import { redisKeywordCatalog } from './keywords';

export const redisEditorUi: DialectEditorUi = {
  keywords: redisKeywordCatalog,
  completion: redisCompletionStrategy
};
