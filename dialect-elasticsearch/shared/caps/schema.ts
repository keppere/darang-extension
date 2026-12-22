import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// Elasticsearch schema capabilities: supportsSchemas/defaultSchemaName reflect
// Elasticsearch's flat index namespace. Only tables (indices) are supported;
// views, triggers, functions, etc. are not applicable.
export const elasticsearchSchemaCapabilities: CapsInput<'schema'> = {
  isSystemSchema(): boolean {
    return false;
  },
  supportsRelations: false,
  compoundDmlDatabase: false,
  dmlFollowsColumnOrigin: false,
  supportsAttachedCatalogs: false,
  routineDdlViaAdapter: false,
  defaultRoutineLanguage: '',
  functionEditor: 'standard',
  fixedDatabaseName: null,
  attachedDatabasesAreSchemas: false,
  supportsTriggerToggle: false,
  entities: {
    tables: true,
    views: false,
    materializedViews: false,
    triggers: false,
    events: false,
    functions: false,
    procedures: false,
    sequences: false,
    enumTypes: false,
    compositeTypes: false,
    domains: false,
    roles: false,
    extensions: false
  }
};
