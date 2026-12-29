import type { DialectUi } from '@host/renderer/dialects';
import { ALIAS_ENGINE, DATA_STREAM_ENGINE } from '@ext/dialect-elasticsearch/shared/tableKinds';
import { callWithPlaceholders, noUserEnums, type QueryAction } from '@host/renderer/explorerMenus';

export const elasticsearchUi: DialectUi = {
  tableMenu: {
    inspectActions: ({ itemName }) => [
      {
        label: 'View Index Mapping',
        sql: `GET ${itemName}/_mapping`,
        tabTitle: `Mapping: ${itemName}`,
        queryMode: 'dsl'
      },
      {
        label: 'View Index Settings',
        sql: `GET ${itemName}/_settings`,
        tabTitle: `Settings: ${itemName}`,
        queryMode: 'dsl'
      }
    ],
    maintenanceActions: ({ itemName }) => {
      const post = (label: string, endpoint: string): QueryAction => ({
        label,
        sql: `POST ${itemName}/${endpoint}`,
        tabTitle: `${label}: ${itemName}`,
        queryMode: 'dsl'
      });
      return [
        post('Refresh Index', '_refresh'),
        post('Flush Index', '_flush'),
        post('Clear Cache', '_cache/clear'),
        post('Force Merge (1 segment)', '_forcemerge?max_num_segments=1'),
        {
          label: 'Index Stats',
          sql: `GET ${itemName}/_stats`,
          tabTitle: `Stats: ${itemName}`,
          queryMode: 'dsl'
        }
      ];
    },
    describeDrop: ({ engine }) => {
      if (engine === ALIAS_ENGINE) {
        return {
          label: 'Delete Alias',
          kind: 'alias',
          consequence: 'Only the alias is deleted. Its indexes and their documents stay.'
        };
      }
      if (engine === DATA_STREAM_ENGINE) {
        return {
          label: 'Delete Data Stream',
          kind: 'data stream',
          consequence: 'The indexes behind it and all their documents are permanently deleted.'
        };
      }
      return undefined;
    },
    hasViewDdl: false,
    qualifiedName: (_database, itemName) => itemName
  },
  // Named `elasticsearch` so the capability snapshot stays identical to core's function name.
  databaseMenu: function elasticsearch() {
    return [];
  },
  routineCall: callWithPlaceholders,
  routineTemplates: null,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: null
};
