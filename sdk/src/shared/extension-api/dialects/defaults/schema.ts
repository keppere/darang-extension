import type { SchemaCapabilities } from '../schema';

export const defaultSchemaCapabilities: SchemaCapabilities = {
  supportsSchemas: false,
  defaultSchemaName: null,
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
  managesOwnTables: false,
  supportsTriggerToggle: false,
  triggerNamesPerTable: false,
  entities: {
    tables: false,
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
