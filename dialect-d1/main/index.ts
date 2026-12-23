import { defineMainExtension } from '@host/main/define';
import { d1Core } from '@ext/dialect-d1/shared';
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

export const d1Main: DialectMain = {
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
    },
    // D1's transaction buffer covers only insertRow/updateRow, not query(): no live transaction.
    liveTransaction: false
  },
  exportSelect: selectAllExportRows,
  runFileDbOps: defaultRunFileDbOps,
  aiProfile: {
    label: 'Cloudflare D1 (SQLite)',
    rules: [
      'D1 is SQLite: quote identifiers with double quotes; string literals use single quotes.',
      'Limit rows with LIMIT n [OFFSET m]. There is no ILIKE; LIKE is case-insensitive for ASCII.',
      "Dates: date('now'), datetime('now','-7 days'), strftime('%Y-%m', ts). Concatenate with ||. Booleans are 0/1.",
      'No extensions and a restricted PRAGMA set; keep to plain SELECT/WITH.'
    ]
  }
};

/** The dialect's main entry: the host registers its core and this main half. */
export const d1MainExtension = defineMainExtension({ kind: 'dialect', core: d1Core, main: d1Main });

export const d1MainPack = d1MainExtension.pack;
