import { defineMainExtension } from '@host/main/define';
import { sqliteCore } from '@ext/dialect-sqlite/shared';
import {
  commonExportStrategy,
  defaultRunFileDbOps,
  selectAllExportRows,
  type DialectMain
} from '@host/main/dialects';
import {
  formatSqliteViewDdl,
  resolveSqliteTriggerDdl,
  sqliteDropTriggerSql,
  sqliteDropViewSql,
  sqliteMasterTableDdl
} from '@ext/dialect-sqlite/shared/family/exportDdl';

export const sqliteMain: DialectMain = {
  exportDialect: {
    ...commonExportStrategy,
    tableDdl: { sqlite: sqliteMasterTableDdl, d1: sqliteMasterTableDdl },
    dropTriggerSql: async (_source, _database, trigger) => sqliteDropTriggerSql(trigger.name),
    dropViewSql: view => sqliteDropViewSql(view.name),
    async viewDdl(source, database, view) {
      return formatSqliteViewDdl(await source.getView(database, view.name, view.schema));
    },
    async triggerDdl(source, database, trigger) {
      return resolveSqliteTriggerDdl(
        await source.getTrigger(database, trigger.name, trigger.schema)
      );
    }
  },
  exportSelect: selectAllExportRows,
  runFileDbOps: defaultRunFileDbOps,
  aiProfile: {
    label: 'SQLite',
    rules: [
      'Quote identifiers with double quotes; string literals use single quotes.',
      'Limit rows with LIMIT n [OFFSET m]. LIKE is case-insensitive for ASCII; there is no ILIKE.',
      "Dates are text/numbers: date('now'), datetime('now','-7 days'), strftime('%Y-%m', ts), julianday(a) - julianday(b).",
      "Concatenate with ||. Aggregates: group_concat(x, ','). Booleans are 0/1.",
      'Types are dynamic; compare like with like. RIGHT and FULL JOIN need SQLite 3.39+, so prefer LEFT JOIN.'
    ]
  }
};

/** The dialect's main entry: the host registers its core and this main half. */
export const sqliteMainExtension = defineMainExtension({
  kind: 'dialect',
  core: sqliteCore,
  main: sqliteMain
});

export const sqliteMainPack = sqliteMainExtension.pack;
