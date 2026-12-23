import type { DialectUi } from '@host/renderer/dialects';
import {
  NO_ACTIONS,
  databaseQualified,
  noUserEnums,
  type QueryAction
} from '@host/renderer/explorerMenus';
import { quoteBracketed } from '@host/shared/dialects/sqlSyntax';
import { mssqlSchemaCapabilities } from '@ext/dialect-mssql/shared/caps/schema';
import { buildMssqlExec } from './mssqlExec';
import { mssqlSequenceStatements } from './mssqlSequence';

type RoutineTemplates = NonNullable<DialectUi['routineTemplates']>;

const MSSQL_DEFAULT_SCHEMA = mssqlSchemaCapabilities.defaultSchemaName ?? 'dbo';

function maintenanceAction(label: string, sql: string, itemName: string): QueryAction {
  return { label, sql, tabTitle: `${label}: ${itemName}` };
}

const mssqlRoutineTemplates: RoutineTemplates = {
  procedure: (_db, schema) => {
    const s = schema || MSSQL_DEFAULT_SCHEMA;
    return {
      schema: s,
      definition: {
        name: 'new_procedure',
        argTypes: '@id INT',
        returnType: 'void',
        language: 'tsql',
        definition: `CREATE OR ALTER PROCEDURE [${s}].[new_procedure]\n  @id INT\nAS\nBEGIN\n  SET NOCOUNT ON;\nEND`
      }
    };
  },
  function: (_db, schema) => {
    const s = schema || MSSQL_DEFAULT_SCHEMA;
    return {
      schema: s,
      definition: {
        name: 'new_function',
        argTypes: '@id INT',
        returnType: 'INT',
        language: 'tsql',
        definition: `CREATE OR ALTER FUNCTION [${s}].[new_function](@id INT)\nRETURNS INT\nAS\nBEGIN\n  RETURN @id;\nEND`
      }
    };
  }
};

/** T-SQL has no CALL: procedures run with EXEC and named parameters (`@x = value`). */
const execWithNamedParameters: DialectUi['routineCall'] = {
  verb: 'Exec',
  sql: async (context, qualifiedName) => {
    // The menu does not always carry the signature, so read it from the catalog when it is missing.
    let signature = context.argTypes;
    if (signature === undefined) {
      try {
        // Dynamic: the IPC seam needs `window`, and the menu tables load at module scope (also in Node).
        const { readProcedureArgTypes } = await import('@host/renderer/schemaObjects');
        signature = await readProcedureArgTypes(
          context.connectionId,
          context.database,
          context.name,
          context.schema
        );
      } catch {
        signature = undefined;
      }
    }
    return buildMssqlExec(qualifiedName, signature);
  }
};

export const mssqlUi: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: context => {
      const schema = context.schema || MSSQL_DEFAULT_SCHEMA;
      const table = quoteBracketed(context.itemName);
      const qName = schema ? `${quoteBracketed(schema)}.${table}` : table;
      const { itemName } = context;
      return [
        maintenanceAction('Update Statistics', `UPDATE STATISTICS ${qName};`, itemName),
        maintenanceAction('Rebuild Indexes', `ALTER INDEX ALL ON ${qName} REBUILD;`, itemName),
        maintenanceAction(
          'Reorganize Indexes',
          `ALTER INDEX ALL ON ${qName} REORGANIZE;`,
          itemName
        ),
        maintenanceAction('Check Table', `DBCC CHECKTABLE (${qName});`, itemName)
      ];
    },
    hasViewDdl: false,
    qualifiedName: databaseQualified
  },
  // Named `mssql` so the capability snapshot stays identical to core's function name.
  databaseMenu: function mssql() {
    return [];
  },
  routineCall: execWithNamedParameters,
  routineTemplates: mssqlRoutineTemplates,
  readUserEnums: noUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: mssqlSequenceStatements
};
