import { defineMainExtension } from '@host/main/define';
import { duckdbCore } from '@ext/dialect-duckdb/shared';
import {
  commonExportStrategy,
  defaultRunFileDbOps,
  selectAllExportRows,
  type DialectMain
} from '@host/main/dialects';
import { backtickObjectStrategy } from './exportObjects';
import { planDuckdbOpen } from '@ext/dialect-duckdb/shared';

export const duckdbMain: DialectMain = {
  exportDialect: { ...commonExportStrategy, ...backtickObjectStrategy },
  exportSelect: selectAllExportRows,
  runFileDbOps: defaultRunFileDbOps,
  aiProfile: {
    label: 'DuckDB',
    rules: [
      'Quote identifiers with double quotes only when needed (names are case-insensitive); string literals use single quotes.',
      'Qualify tables as schema.table (default schema main), or catalog.schema.table for an attached database.',
      'Limit rows with LIMIT n [OFFSET m]. Case-insensitive match: ILIKE. Lists are 1-indexed: list[1], list[2:3].',
      "Dates: now(), current_date, now() - INTERVAL 7 DAY, date_trunc('month', ts), strftime(ts, '%Y-%m'), date_diff('day', a, b).",
      'Casts: expr::type, CAST(expr AS type), TRY_CAST for a NULL instead of an error. / is true division; // is integer division.',
      'Shortcuts: SELECT * EXCLUDE (col), SELECT * REPLACE (expr AS col), GROUP BY ALL, ORDER BY ALL, and FROM tbl without SELECT.',
      "Aggregates: string_agg(x, ','), list(x), arg_max(value, by), median(x), quantile_cont(x, 0.9), count(*) FILTER (WHERE cond).",
      "Files are tables: read_parquet('f.parquet'), read_csv('f.csv'), read_json('f.json'). Only read a file the user named; never write one."
    ]
  },
  validateBeforeTest(config, fileExists) {
    planDuckdbOpen(config, fileExists);
  }
};

/** The dialect's main entry: the host registers its core and this main half. */
export const duckdbMainExtension = defineMainExtension({
  kind: 'dialect',
  core: duckdbCore,
  main: duckdbMain
});

export const duckdbMainPack = duckdbMainExtension.pack;
