import { defineMainExtension } from '@host/main/define';
import { mysqlCore } from '@ext/dialect-mysql/shared';
import { hasPlainBackslash } from '@ext/dialect-mysql/shared/mysqlIdent';
import type { DialectMain, ExportSelectStrategy } from '@host/main/dialects';
import { buildMysqlExportSelectList, formatUnixTimestampToUtc } from './export/exportSelectList';
import { mysqlStrategy } from './export/mysql';
import { mysqlDialect } from './backup/mysqlDialect';

const mysqlExportSelect: ExportSelectStrategy = async ({
  adapter,
  database,
  schema,
  tableName,
  keyCols,
  quote,
  format
}) => {
  let select = '*';
  let keyTypes: Record<string, string> | undefined;
  const timestampCols = new Set<string>();
  try {
    const cols = await adapter.getColumns(database, tableName, schema || undefined);
    const kt: Record<string, string> = {};
    for (const c of cols) {
      if (keyCols.includes(c.name)) {
        kt[c.name] = c.type;
      }
      if (c.type.toLowerCase().startsWith('timestamp')) {
        timestampCols.add(c.name);
      }
    }
    keyTypes = kt;
    select = buildMysqlExportSelectList(cols, keyCols, quote, format);
  } catch {
    select = '*';
  }
  const formatRows = (rows: Record<string, unknown>[]) => {
    if (timestampCols.size === 0) return rows;
    for (const row of rows) {
      for (const c of timestampCols) {
        if (row[c] !== undefined && row[c] !== null) {
          row[c] = formatUnixTimestampToUtc(row[c]);
        }
      }
    }
    return rows;
  };
  return { select, keyTypes, formatRows };
};

export const mysqlMain: DialectMain = {
  exportDialect: mysqlStrategy,
  exportSelect: mysqlExportSelect,
  backup: mysqlDialect,
  runFileDbOps: {
    adminDatabase: 'information_schema',
    dropDatabase: async (adapter, stmt) => {
      await adapter.query(
        stmt,
        [],
        'information_schema',
        undefined,
        undefined,
        undefined,
        undefined,
        { isFileText: true }
      );
    },
    afterCreateDatabase: async () => {},
    sendsUse: true,
    databaseStatementsCommit: true,
    sendsFileBytes: true,
    backslashRule: {
      setting: /sql_mode/i,
      isPlainCharacter: async (adapter, sessionKey) => {
        const { rows } = await adapter.query<{ sqlMode?: string }>(
          'SELECT @@SESSION.sql_mode AS sqlMode',
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { sessionKey }
        );
        return hasPlainBackslash(rows[0]?.sqlMode);
      }
    }
  },
  aiProfile: {
    label: 'MySQL / MariaDB',
    rules: [
      'Quote identifiers with backticks; string literals use single quotes.',
      'Limit rows with LIMIT n [OFFSET m]. Comparisons are case-insensitive under the default collations.',
      "Dates: NOW(), CURDATE(), DATE_SUB(NOW(), INTERVAL 7 DAY), DATE_FORMAT(ts, '%Y-%m'), TIMESTAMPDIFF(unit, a, b).",
      'Concatenate with CONCAT(); || is logical OR unless PIPES_AS_CONCAT is set.',
      "Aggregates: GROUP_CONCAT(x SEPARATOR ','). ONLY_FULL_GROUP_BY is usually on: every selected column must be grouped or aggregated.",
      "JSON: col->>'$.key'. Upsert: INSERT … ON DUPLICATE KEY UPDATE. Booleans are 1/0."
    ]
  }
};

/** The dialect's main entry: the host registers its core and this main half. */
export const mysqlMainExtension = defineMainExtension({
  kind: 'dialect',
  core: mysqlCore,
  main: mysqlMain
});

export const mysqlMainPack = mysqlMainExtension.pack;
