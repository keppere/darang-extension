import type { DialectUi } from '@host/renderer/dialects';
import { NO_ACTIONS, callWithPlaceholders, noUserEnums } from '@host/renderer/explorerMenus';

export const redisUi: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: NO_ACTIONS,
    hasViewDdl: false,
    qualifiedName: (_database, itemName) => itemName
  },
  databaseMenu: function redis({ deps, database }) {
    return [
      {
        label: 'Open Pub/Sub',
        onClick: () => {
          void import('@host/renderer/tabs').then(({ openTab }) => {
            openTab(
              'redis-pubsub',
              { connectionId: deps.connectionId, database },
              { title: `Pub/Sub · ${database}`, connectionId: deps.connectionId, database }
            );
          });
        }
      }
    ];
  },
  routineCall: callWithPlaceholders,
  routineTemplates: null,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: null
};
