import type { DialectUi, UserEnumContext } from '@host/renderer/dialects';
import { NO_ACTIONS, callWithPlaceholders, databaseQualified } from '@host/renderer/explorerMenus';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';

const log = rootLog.child('duckdb-table-definition');

/**
 * A map from an enum's inline signature (`ENUM('a', 'b')`) to the name of the user type that has
 * those labels, for columns whose catalog reports the inline signature. An empty name means two
 * types share the labels and cannot be told apart.
 */
async function readDuckdbUserEnums(ctx: UserEnumContext): Promise<Map<string, string> | undefined> {
  const tableSchema = ctx.schema || 'main';
  try {
    // Dynamic: the query seam reaches the stores, which must not load with the menu tables that
    // read this module at module scope.
    const { executeReadOnlyQuery } = await import('@host/renderer/query');
    const res = await executeReadOnlyQuery(
      ctx.connectionId,
      // Only the table's own catalog and schema: a name from another schema would not resolve there.
      `SELECT schema_name, type_name, labels FROM duckdb_types() WHERE NOT internal AND logical_type = 'ENUM' AND database_name = current_database() AND schema_name = '${tableSchema.replace(/'/g, "''")}'`,
      ctx.database
    );
    if (!res?.rows?.length) return undefined;
    const enums = new Map<string, string>();
    for (const row of res.rows as Array<{
      schema_name?: string;
      type_name?: string;
      labels?: unknown;
    }>) {
      const labels = Array.isArray(row.labels)
        ? row.labels
        : (row.labels as { items?: unknown[] })?.items;
      if (row.type_name && Array.isArray(labels)) {
        const sig =
          'ENUM(' + labels.map(l => `'${String(l).replace(/'/g, "''")}'`).join(', ') + ')';
        const named =
          tableSchema === 'main' ? row.type_name : `"${tableSchema}"."${row.type_name}"`;
        enums.set(sig, enums.has(sig) ? '' : named);
      }
    }
    return enums;
  } catch (err) {
    log.warn('Could not read the user enum types; enum columns show their inline form', {
      error: errorMessage(err)
    });
    return undefined;
  }
}

export const duckdbUi: DialectUi = {
  tableMenu: {
    inspectActions: NO_ACTIONS,
    maintenanceActions: NO_ACTIONS,
    hasViewDdl: false,
    qualifiedName: databaseQualified
  },
  // Named `duckdb` so the capability snapshot stays identical to core's function name.
  databaseMenu: function duckdb() {
    return [];
  },
  routineCall: callWithPlaceholders,
  routineTemplates: null,
  readUserEnums: readDuckdbUserEnums,
  namedTimeZonesProbe: null,
  functionEditor: null,
  sequenceStatements: null
};
