import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

const PG_SYSTEM_SCHEMAS = ['pg_catalog', 'pg_toast', 'information_schema'];

export const postgresSchemaCapabilities: CapsInput<'schema'> = {
  supportsSchemas: true,
  defaultSchemaName: 'public',
  isSystemSchema(name: string): boolean {
    return (
      PG_SYSTEM_SCHEMAS.includes(name) ||
      name.startsWith('pg_temp') ||
      name.startsWith('pg_toast_temp')
    );
  },
  supportsRelations: true,
  compoundDmlDatabase: true,
  dmlFollowsColumnOrigin: false,
  supportsAttachedCatalogs: false,
  routineDdlViaAdapter: false,
  defaultRoutineLanguage: '',
  functionEditor: 'standard',
  fixedDatabaseName: null,
  attachedDatabasesAreSchemas: false,
  supportsTriggerToggle: false,
  triggerNamesPerTable: true,
  entities: {
    tables: true,
    views: true,
    materializedViews: true,
    triggers: true,
    events: false,
    functions: true,
    procedures: true,
    sequences: true,
    enumTypes: true,
    compositeTypes: true,
    domains: true,
    roles: true,
    extensions: true
  }
};
