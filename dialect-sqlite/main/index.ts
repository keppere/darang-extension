import { defineMainExtension } from '@host/main/define';
import { sqliteCore } from '@ext/dialect-sqlite/shared';
import { sqliteForeignKeyGuard } from '@ext/dialect-sqlite/shared/caps/export';
import { commonExportStrategy, defaultRunFileDbOps, type DialectMain } from '@host/main/dialects';
import {
  resolveSqliteTriggerDdl,
  sqliteAutoIncrementSql,
  sqliteDropTriggerSql,
  sqliteDropViewSql,
  sqliteMasterTableDdl,
  sqliteMasterViewDdl
} from '@ext/dialect-sqlite/shared/family/exportDdl';
import { sqliteExportRows } from '@ext/dialect-sqlite/shared/family/exportRows';

export const sqliteMain: DialectMain = {
  exportDialect: {
    ...commonExportStrategy,
    // Inside a transaction the setting does nothing, and it stays on the connection after the transfer.
    async liveForeignKeyGuard(target, database) {
      const { rows } = await target.query('PRAGMA foreign_keys', [], database);
      return Number(rows[0]?.foreign_keys) === 1 ? sqliteForeignKeyGuard : null;
    },
    tableDdl: { sqlite: sqliteMasterTableDdl, d1: sqliteMasterTableDdl },
    dropTriggerSql: async (_source, _database, trigger) => sqliteDropTriggerSql(trigger.name),
    dropViewSql: view => sqliteDropViewSql(view.name),
    // The adapter's view has no column list: a live transfer runs the stored text as well.
    liveObjectsUseDdl: true,
    viewDdl: (source, database, view) => sqliteMasterViewDdl(source, database, view.name),
    identityResetSql: (source, database, table) =>
      sqliteAutoIncrementSql(source, database, table.name),
    async triggerDdl(source, database, trigger) {
      return resolveSqliteTriggerDdl(
        await source.getTrigger(database, trigger.name, trigger.schema)
      );
    }
  },
  exportSelect: sqliteExportRows,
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
