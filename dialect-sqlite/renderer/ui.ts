import type { DialectUi } from '@host/renderer/dialects';
import {
  NO_ACTIONS,
  callWithPlaceholders,
  databaseQualified,
  noUserEnums,
  type QueryAction
} from '@host/renderer/explorerMenus';
import { sqliteDatabaseMenuItems } from './sqliteDatabaseMenu';

export const sqliteUi: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: ({ itemName, statementSchema, tableInfo }) => {
      if (tableInfo?.virtualModule !== 'fts5' && tableInfo?.virtualModule !== 'fts4') return [];
      const table =
        statementSchema === 'main' ? `"${itemName}"` : `"${statementSchema}"."${itemName}"`;
      const command = (op: string): QueryAction => ({
        label: `${op[0].toUpperCase()}${op.slice(1)} FTS index`,
        sql: `INSERT INTO ${table}("${itemName}") VALUES('${op}');`,
        tabTitle: `${op}: ${itemName}`,
        opensAsBrowseTab: true
      });
      return [command('rebuild'), command('optimize')];
    },
    hasViewDdl: true,
    qualifiedName: databaseQualified
  },
  databaseMenu: sqliteDatabaseMenuItems,
  routineCall: callWithPlaceholders,
  routineTemplates: null,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: null
};
