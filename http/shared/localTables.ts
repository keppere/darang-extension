import type { LocalTableDef } from '@host/shared/localTables';

export const HTTP_LOCAL_TABLES: readonly LocalTableDef[] = [
  {
    // Files the user picked on this device: `ownerId` is the request that may send one, or the environment that may use
    // it as a certificate. Never synced: a path that arrives in a collection is no permission to read it.
    name: 'http_file_grants',
    ddl: `
      CREATE TABLE IF NOT EXISTS http_file_grants (
        ownerId   TEXT NOT NULL,
        path      TEXT NOT NULL,
        grantedAt TEXT NOT NULL,
        PRIMARY KEY (ownerId, path)
      );`,
    purgeWithConnection: { column: 'ownerId', userScoped: false }
  }
];
