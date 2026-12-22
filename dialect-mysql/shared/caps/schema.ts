import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

declare module '@host/shared/dialects/schema' {
  interface ExtensionFunctionEditors {
    mysql: true;
  }
}

export const mysqlSchemaCapabilities: CapsInput<'schema'> = {
  isSystemSchema(): boolean {
    return false;
  },
  supportsRelations: true,
  compoundDmlDatabase: false,
  dmlFollowsColumnOrigin: true,
  supportsAttachedCatalogs: false,
  routineDdlViaAdapter: true,
  defaultRoutineLanguage: '',
  functionEditor: 'mysql',
  fixedDatabaseName: null,
  attachedDatabasesAreSchemas: false,
  supportsTriggerToggle: false,
  entities: {
    tables: true,
    views: true,
    materializedViews: false,
    triggers: true,
    events: true,
    functions: true,
    procedures: true,
    sequences: false,
    enumTypes: false,
    compositeTypes: false,
    domains: false,
    roles: false,
    extensions: false
  }
};

export const mariadbSchemaCapabilities: CapsInput<'schema'> = {
  ...mysqlSchemaCapabilities,
  entities: {
    ...mysqlSchemaCapabilities.entities,
    sequences: true
  }
};
