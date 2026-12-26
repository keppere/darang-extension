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
  },
  {
    // Requests that were sent from this device, never synced: templates with their credentials masked, and no replies.
    name: 'http_history',
    ddl: `
      CREATE TABLE IF NOT EXISTS http_history (
        id            TEXT PRIMARY KEY,
        userId        TEXT NOT NULL,
        sentAt        INTEGER NOT NULL,
        environmentId TEXT,
        collectionId  TEXT,
        requestId     TEXT,
        name          TEXT NOT NULL,
        template      TEXT NOT NULL,
        isBodyLeftOut INTEGER NOT NULL,
        method        TEXT NOT NULL,
        url           TEXT NOT NULL,
        status        INTEGER,
        durationMs    INTEGER NOT NULL,
        size          INTEGER
      );
      CREATE INDEX IF NOT EXISTS http_history_by_time ON http_history (userId, sentAt);`,
    purgeWithConnection: { column: 'environmentId', userScoped: true }
  },
  {
    // The scripts that may run on this device, by the SHA-256 of their text, never synced: a script that arrives in a
    // collection, or is changed there, is somebody else's until the user allows it here.
    name: 'http_allowed_scripts',
    ddl: `
      CREATE TABLE IF NOT EXISTS http_allowed_scripts (
        hash      TEXT PRIMARY KEY,
        allowedAt TEXT NOT NULL
      );`
  },
  {
    // The folder of this device a collection is kept in as files, never synced. The base is the document as both sides
    // had it at the last write or read, as plain text like the document itself.
    name: 'http_folder_links',
    ddl: `
      CREATE TABLE IF NOT EXISTS http_folder_links (
        collectionId TEXT PRIMARY KEY,
        path         TEXT NOT NULL,
        baseName     TEXT,
        baseContent  TEXT
      );`
  }
];
