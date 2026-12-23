import type { DialectKeywordCatalog } from '@host/renderer/sqlKeywords';
import {
  SQLITE_FAMILY_AUTOCOMPLETE_PHRASES,
  SQLITE_FAMILY_FUNCTIONS,
  SQLITE_FAMILY_KEYWORDS,
  SQLITE_FAMILY_TYPES
} from '@ext/dialect-sqlite/renderer/family/keywords';

export const d1KeywordCatalog: DialectKeywordCatalog = {
  dialect: 'd1',
  keywords: SQLITE_FAMILY_KEYWORDS,
  types: SQLITE_FAMILY_TYPES,
  phrases: SQLITE_FAMILY_AUTOCOMPLETE_PHRASES,
  functions: SQLITE_FAMILY_FUNCTIONS
};
