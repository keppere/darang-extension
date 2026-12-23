import type { DialectEditorUi } from '@host/renderer/dialects';
import { d1CompletionStrategy } from './completion';
import { d1KeywordCatalog } from './keywords';

export const d1EditorUi: DialectEditorUi = {
  keywords: d1KeywordCatalog,
  completion: d1CompletionStrategy
};
