import type { DialectEditorUi } from '@host/renderer/dialects';
import { duckdbCompletionStrategy } from './completion';
import { duckdbKeywordCatalog } from './keywords';

export const duckdbEditorUi: DialectEditorUi = {
  keywords: duckdbKeywordCatalog,
  completion: duckdbCompletionStrategy
};
