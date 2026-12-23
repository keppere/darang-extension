import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// No adapter is registered for 'mssql' in electron/adapters/registry.ts (see the
// adapterRegistry.register(...) calls in electron/main.ts), and no connection form offers
// it — this dialect is unreachable in the running app today. It only exists in the
// `DialectId` union as groundwork for future work. This file is an explicit, minimal
// placeholder (not a real implementation) so the capability map stays total, mirroring
// table-editor/mssql.ts's reasoning.
// supportsSchemas/defaultSchemaName reflect actual SQL Server behavior (schemas, default
// "dbo") rather than "false/null like everyone else" — sqlCompletionProvider.ts already
// special-cased mssql as multi-schema with a "dbo" default before any capability registry
// existed, so this mirrors that forward-looking intent instead of contradicting it.
export const mssqlSchemaCapabilities: CapsInput<'schema'> = {
  supportsSchemas: true,
  defaultSchemaName: 'dbo',
  isSystemSchema(name: string): boolean {
    const lower = name.toLowerCase();
    return (
      lower === 'sys' ||
      lower === 'information_schema' ||
      lower === 'guest' ||
      lower.startsWith('db_')
    );
  },
  supportsRelations: true,
  compoundDmlDatabase: true,
  dmlFollowsColumnOrigin: false,
  supportsAttachedCatalogs: false,
  routineDdlViaAdapter: true,
  defaultRoutineLanguage: 'tsql',
  functionEditor: 'procedure',
  fixedDatabaseName: null,
  attachedDatabasesAreSchemas: false,
  supportsTriggerToggle: true,
  entities: {
    tables: true,
    views: true,
    materializedViews: false,
    triggers: true,
    events: false,
    functions: true,
    procedures: true,
    sequences: true,
    enumTypes: false,
    compositeTypes: false,
    domains: false,
    roles: false,
    extensions: false
  }
};
