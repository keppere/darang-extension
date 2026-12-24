import type { DialectUi } from '@host/renderer/dialects';
import { NO_ACTIONS, callWithPlaceholders, noUserEnums } from '@host/renderer/explorerMenus';

export const mongoUi: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: NO_ACTIONS,
    hasViewDdl: false,
    qualifiedName: (database, itemName) => `${database}.${itemName}`
  },
  databaseMenu: () => [],
  openTable: async target => {
    const { openMongoDocumentsTab } = await import('./documents/mongoDocumentsTabKind');
    return openMongoDocumentsTab(target);
  },
  routineCall: callWithPlaceholders,
  routineTemplates: null,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: null
};
