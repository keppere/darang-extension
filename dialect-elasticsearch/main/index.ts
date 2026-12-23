import { defineMainExtension } from '@host/main/define';
import { elasticsearchCore } from '@ext/dialect-elasticsearch/shared';
import {
  commonExportStrategy,
  defaultRunFileDbOps,
  type DialectMain,
  type ExportSelectStrategy
} from '@host/main/dialects';
import { backtickObjectStrategy } from './exportObjects';

/**
 * Elasticsearch SQL cannot select, order or compare the `_id` metadata field, which the adapter reports as
 * the primary key, and has no OFFSET. The adapter's cursor walks the whole `SELECT *`, so there is no key to
 * page on. The exported rows therefore carry no `_id` value.
 */
const elasticsearchExportSelect: ExportSelectStrategy = async () => ({
  select: '*',
  formatRows: rows => rows,
  pagedByDriver: true
});

export const elasticsearchMain: DialectMain = {
  exportDialect: { ...commonExportStrategy, ...backtickObjectStrategy },
  exportSelect: elasticsearchExportSelect,
  runFileDbOps: defaultRunFileDbOps,
  aiProfile: {
    label: 'Elasticsearch (SQL)',
    rules: [
      'Write Elasticsearch SQL: SELECT … FROM "index-name" [WHERE …] [GROUP BY …] [ORDER BY …] LIMIT n. Quote index and field names that contain - . or reserved words.',
      'There are no joins, no subqueries in FROM, and no writes.',
      "Text fields are analysed: filter and group on the keyword sub-field (field.keyword) for exact match and aggregation; use MATCH(field, 'text') or QUERY('…') for full-text search.",
      "Dates: NOW(), NOW() - INTERVAL 7 DAYS, DATE_TRUNC('month', ts), HISTOGRAM(ts, INTERVAL 1 DAY).",
      'Always add LIMIT; unbounded result sets are paged and expensive.'
    ]
  }
};

/** The dialect's main entry: the host registers its core and this main half. */
export const elasticsearchMainExtension = defineMainExtension({
  kind: 'dialect',
  core: elasticsearchCore,
  main: elasticsearchMain
});

export const elasticsearchMainPack = elasticsearchMainExtension.pack;
