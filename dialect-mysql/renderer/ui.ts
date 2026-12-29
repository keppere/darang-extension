import { lazy } from 'react';
import type { DialectUi } from '@host/renderer/dialects';
import {
  NO_ACTIONS,
  databaseQualified,
  noUserEnums,
  type QueryAction
} from '@host/renderer/explorerMenus';
import { quoteBackticked } from '@host/shared/dialects/sqlSyntax';
import { buildMysqlCall } from './mysqlRoutineParams';
import { mysqlSequenceStatements } from './mysqlSequence';

type RoutineTemplates = NonNullable<DialectUi['routineTemplates']>;

const MySQLFunctionEditor = lazy(() =>
  import('./MySQLFunctionEditor').then(m => ({ default: m.MySQLFunctionEditor }))
);

const mysqlRoutineTemplates: RoutineTemplates = {
  procedure: (db, schema) => ({
    schema,
    definition: {
      name: 'new_procedure',
      argTypes: '',
      returnType: 'void',
      language: 'sql',
      definition: `CREATE PROCEDURE ${quoteBackticked(db)}.\`new_procedure\`()\nBEGIN\n  -- routine body goes here\nEND`
    }
  }),
  function: (db, schema) => ({
    schema,
    definition: {
      name: 'new_function',
      argTypes: 'p INT',
      returnType: 'INT',
      language: 'sql',
      definition: `CREATE FUNCTION ${quoteBackticked(db)}.\`new_function\`(p INT)\nRETURNS INT\nDETERMINISTIC\nBEGIN\n  RETURN p;\nEND`
    }
  })
};

export const mysqlUi: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: ({ database, itemName }) => {
      const qName = `${quoteBackticked(database)}.${quoteBackticked(itemName)}`;
      const action = (verb: string, sqlVerb: string): QueryAction => ({
        label: `${verb} Table`,
        sql: `${sqlVerb} TABLE ${qName};`,
        tabTitle: `${verb}: ${itemName}`
      });
      return [
        action('Optimize', 'OPTIMIZE'),
        action('Analyze', 'ANALYZE'),
        action('Check', 'CHECK'),
        action('Repair', 'REPAIR')
      ];
    },
    hasViewDdl: false,
    qualifiedName: databaseQualified
  },
  // Named `mysql` so the capability snapshot stays identical to core's function name.
  databaseMenu: function mysql() {
    return [];
  },
  routineCall: {
    verb: 'Call',
    sql: async (context, qualifiedName) => buildMysqlCall(qualifiedName, context.argTypes ?? '')
  },
  routineTemplates: mysqlRoutineTemplates,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: 'SELECT Name FROM mysql.time_zone_name LIMIT 1',
  functionEditor: MySQLFunctionEditor,
  sequenceStatements: mysqlSequenceStatements
};
