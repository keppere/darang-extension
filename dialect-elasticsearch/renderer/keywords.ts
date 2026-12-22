// ──────────────────────────────────────────────
// keywords.ts — Elasticsearch SQL keyword, type and function catalog.
// ──────────────────────────────────────────────

import { fn, type DialectKeywordCatalog } from '@host/renderer/sqlKeywords';
import {
  SQLITE_FAMILY_AUTOCOMPLETE_PHRASES,
  SQLITE_FAMILY_FUNCTIONS,
  SQLITE_FAMILY_KEYWORDS
} from '@ext/dialect-sqlite/renderer/family/keywords';

export const elasticsearchKeywordCatalog: DialectKeywordCatalog = {
  dialect: 'elasticsearch',
  keywords: [...SQLITE_FAMILY_KEYWORDS, 'ANALYZE', 'EXPLAIN', 'MATCH', 'QUERY', 'SCORE', 'TIME'],
  types: [
    'BOOLEAN',
    'BYTE',
    'SHORT',
    'INTEGER',
    'LONG',
    'FLOAT',
    'DOUBLE',
    'KEYWORD',
    'TEXT',
    'DATE',
    'DATETIME',
    'IP',
    'GEO_POINT',
    'GEO_SHAPE'
  ],
  phrases: [...SQLITE_FAMILY_AUTOCOMPLETE_PHRASES, 'MATCH QUERY', 'GROUP BY HISTOGRAM'],
  functions: [
    ...SQLITE_FAMILY_FUNCTIONS,
    fn(
      'MATCH',
      ['field', 'query'],
      'string',
      'Full-text match predicate on an indexed text field in Elasticsearch SQL.'
    ),
    fn(
      'QUERY',
      ['query_string'],
      'string',
      'Lucene query string predicate for flexible full-text search in Elasticsearch SQL.'
    ),
    fn('SCORE', [], 'system', 'Relevance score (_score) of the matched document.', 'SCORE()$0'),
    fn(
      'HISTOGRAM',
      ['field', 'interval'],
      'numeric',
      'Bucket values into fixed-interval histogram buckets for grouping.'
    ),
    fn(
      'KURTOSIS',
      ['field'],
      'aggregate',
      'Calculates the kurtosis (tailedness) of a distribution.'
    ),
    fn(
      'SKEWNESS',
      ['field'],
      'aggregate',
      'Calculates the skewness (asymmetry) of a distribution.'
    ),
    fn('STDDEV_POP', ['field'], 'aggregate', 'Population standard deviation of numeric values.'),
    fn('STDDEV_SAMP', ['field'], 'aggregate', 'Sample standard deviation of numeric values.'),
    fn('VAR_POP', ['field'], 'aggregate', 'Population variance of numeric values.'),
    fn('VAR_SAMP', ['field'], 'aggregate', 'Sample variance of numeric values.'),
    fn(
      'TODATETIME',
      ['string'],
      'datetime',
      'Converts a formatted string or epoch milliseconds into a datetime value.'
    )
  ]
};
