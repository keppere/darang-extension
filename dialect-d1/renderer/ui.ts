import type { DialectUi } from '@host/renderer/dialects';
import {
  NO_ACTIONS,
  callWithPlaceholders,
  databaseQualified,
  noUserEnums
} from '@host/renderer/explorerMenus';

export const d1Ui: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: NO_ACTIONS,
    hasViewDdl: true,
    qualifiedName: databaseQualified
  },
  // Named `d1` so the capability snapshot stays identical to core's function name.
  databaseMenu: function d1() {
    return [];
  },
  routineCall: callWithPlaceholders,
  routineTemplates: null,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: null
};
