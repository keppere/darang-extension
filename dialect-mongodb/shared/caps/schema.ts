import type { CapsInput } from '@host/shared/dialects/defineDialectCore';

// Collections are listed as tables and views as views. The host's own create, edit and drop actions write SQL.
export const mongoSchemaCapabilities: CapsInput<'schema'> = {
  managesOwnTables: true,
  entities: { tables: true, views: true }
};
