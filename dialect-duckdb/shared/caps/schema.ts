import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// `duckdb_schemas().internal` is true even for a user's own `main`, so the system schemas are named here
// rather than read from the catalog.
const DUCKDB_SYSTEM_SCHEMAS = ['information_schema', 'pg_catalog'];

// A DuckDB instance holds catalogs (the file plus any ATTACHed database), each with schemas (default `main`).
// Functions (macros), sequences and enum types exist in DuckDB but stay off until their adapter methods and
// tree fetchers land together: enabling one without the other is
// the "creatable but not browsable" gap `src/dialects/CLAUDE.md` warns about. DuckDB has no triggers, events,
// procedures, materialized views, roles or extensions that the explorer manages.
export const duckdbSchemaCapabilities: CapsInput<'schema'> = {
  supportsSchemas: true,
  defaultSchemaName: 'main',
  isSystemSchema(name: string): boolean {
    return DUCKDB_SYSTEM_SCHEMAS.includes(name);
  },
  supportsRelations: true,
  compoundDmlDatabase: true,
  dmlFollowsColumnOrigin: false,
  supportsAttachedCatalogs: true,
  routineDdlViaAdapter: false,
  defaultRoutineLanguage: '',
  functionEditor: 'standard',
  fixedDatabaseName: null,
  attachedDatabasesAreSchemas: false,
  supportsTriggerToggle: false,
  entities: {
    tables: true,
    views: true,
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
