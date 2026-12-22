import type { DialectUi } from '@host/renderer/dialects';
import {
  NO_ACTIONS,
  callWithPlaceholders,
  databaseQualified,
  noUserEnums
} from '@host/renderer/explorerMenus';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';
import { postgresSchemaCapabilities } from '@ext/dialect-postgresql/shared/caps/schema';

type RoutineTemplates = NonNullable<DialectUi['routineTemplates']>;

const POSTGRES_DEFAULT_SCHEMA = postgresSchemaCapabilities.defaultSchemaName;

const postgresRoutineTemplates: RoutineTemplates = {
  procedure: (_db, schema) => {
    const q = schema && schema !== POSTGRES_DEFAULT_SCHEMA ? `${quoteDoubleQuoted(schema)}.` : '';
    return {
      schema,
      definition: {
        name: 'new_procedure',
        argTypes: '',
        returnType: 'void',
        language: 'plpgsql',
        definition: `CREATE OR REPLACE PROCEDURE ${q}new_procedure()\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  -- routine body goes here\nEND;\n$$;`
      }
    };
  },
  function: (_db, schema) => {
    const q = schema && schema !== POSTGRES_DEFAULT_SCHEMA ? `${quoteDoubleQuoted(schema)}.` : '';
    return {
      schema,
      definition: {
        name: 'new_function',
        argTypes: '',
        returnType: 'integer',
        language: 'plpgsql',
        definition: `CREATE OR REPLACE FUNCTION ${q}new_function()\nRETURNS integer\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  -- routine body goes here\n  RETURN 1;\nEND;\n$$;`
      }
    };
  }
};

export const postgresqlUi: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: context => {
      const schema = context.schema || POSTGRES_DEFAULT_SCHEMA;
      const table = quoteDoubleQuoted(context.itemName);
      const qName = schema ? `${quoteDoubleQuoted(schema)}.${table}` : table;
      const { itemName } = context;
      return [
        { label: 'Vacuum', sql: `VACUUM (VERBOSE) ${qName};`, tabTitle: `Vacuum: ${itemName}` },
        {
          label: 'Vacuum Full',
          sql: `VACUUM (FULL, VERBOSE) ${qName};`,
          tabTitle: `Vacuum Full: ${itemName}`
        },
        { label: 'Analyze', sql: `ANALYZE (VERBOSE) ${qName};`, tabTitle: `Analyze: ${itemName}` }
      ];
    },
    hasViewDdl: false,
    qualifiedName: databaseQualified
  },
  // Named `postgresql` so the capability snapshot stays identical to core's function name.
  databaseMenu: function postgresql() {
    return [];
  },
  routineCall: callWithPlaceholders,
  routineTemplates: postgresRoutineTemplates,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: null
};
