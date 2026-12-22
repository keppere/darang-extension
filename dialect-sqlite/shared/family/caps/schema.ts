import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

export const sqliteFamilySchemaCapabilities: CapsInput<'schema'> = {
  isSystemSchema(): boolean {
    return false;
  },
  supportsRelations: true,
  compoundDmlDatabase: false,
  dmlFollowsColumnOrigin: false,
  supportsAttachedCatalogs: false,
  routineDdlViaAdapter: false,
  defaultRoutineLanguage: '',
  functionEditor: 'standard',
  fixedDatabaseName: 'main',
  attachedDatabasesAreSchemas: true,
  supportsTriggerToggle: false,
  entities: {
    tables: true,
    views: true,
    materializedViews: false,
    triggers: true,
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
