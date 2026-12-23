import { defineMainExtension } from '@host/main/define';
import { mssqlCore } from '@ext/dialect-mssql/shared';
import type { DialectMain, ExportSelectStrategy } from '@host/main/dialects';
import { buildMssqlExportSelectList } from './export/mssqlExportSelect';
import { mssqlStrategy } from './export/mssql';

const mssqlExportSelect: ExportSelectStrategy = async ({
  adapter,
  database,
  schema,
  tableName,
  keyCols,
  quote
}) => {
  try {
    const cols = await adapter.getColumns(database, tableName, schema || undefined);
    return {
      select: buildMssqlExportSelectList(cols, keyCols, quote),
      formatRows: rows => rows
    };
  } catch {
    return { select: '*', formatRows: rows => rows };
  }
};

export const mssqlMain: DialectMain = {
  exportDialect: mssqlStrategy,
  exportSelect: mssqlExportSelect,
  runFileDbOps: {
    adminDatabase: 'master',
    // The adapter closes its own pools to the database first; a raw DROP fails while one is open.
    dropDatabase: async (adapter, _stmt, name) => {
      await adapter.dropDatabase(name);
    },
    afterCreateDatabase: async () => {},
    sendsUse: false
  },
  aiProfile: {
    label: 'SQL Server (T-SQL)',
    rules: [
      'Quote identifiers with square brackets [name]; there is no LIMIT.',
      'Limit rows with SELECT TOP (n) …, or ORDER BY … OFFSET m ROWS FETCH NEXT n ROWS ONLY (ORDER BY is required).',
      'ORDER BY is not allowed in a subquery, view or CTE unless it has TOP or OFFSET.',
      "Dates: GETDATE(), SYSDATETIME(), DATEADD(day, -7, GETDATE()), DATEDIFF(day, a, b), FORMAT(ts, 'yyyy-MM'), CONVERT(date, ts).",
      "Concatenate with + or CONCAT(); ISNULL(a, b) or COALESCE. Aggregates: STRING_AGG(x, ','). Unicode literals: N'text'.",
      'Default schema is dbo; qualify as schema.table. Booleans are bit (1/0). Use OUTPUT instead of RETURNING.'
    ]
  }
};

/** The dialect's main entry: the host registers its core and this main half. */
export const mssqlMainExtension = defineMainExtension({
  kind: 'dialect',
  core: mssqlCore,
  main: mssqlMain
});

export const mssqlMainPack = mssqlMainExtension.pack;
