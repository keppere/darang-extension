/**
 * SQLite open-mode and per-connection PRAGMA settings. All optional — an absent field keeps
 * better-sqlite3 / SQLite's own default (read-write, `foreign_keys` forced ON by Darang, no
 * busy timeout, default journal/synchronous).
 */
export interface SqliteOptions {
  /** Open the database file read-only. Incompatible with `:memory:` and creating a new file. */
  readOnly?: boolean;
  /** Throw on connect if the file doesn't exist instead of creating it. */
  fileMustExist?: boolean;
  /** Milliseconds to wait on a locked database before failing (`SQLITE_BUSY`). */
  busyTimeout?: number;
  /** `PRAGMA foreign_keys`. Darang defaults this ON; set false to leave enforcement off. */
  foreignKeys?: boolean;
  /** `PRAGMA journal_mode`. Not applied to a read-only connection. */
  journalMode?: 'delete' | 'truncate' | 'persist' | 'memory' | 'wal' | 'off';
  /** `PRAGMA synchronous`. Not applied to a read-only connection. */
  synchronous?: 'off' | 'normal' | 'full' | 'extra';
  /** `PRAGMA cache_size` — pages when positive, KiB when negative (passed through verbatim). */
  cacheSize?: number;
}

declare module '@shared/types/connection.types' {
  interface ConnectionConfig {
    /** SQLite only: open-mode + PRAGMA settings applied on connect. */
    sqliteOptions?: SqliteOptions;
    /** SQLite only: file paths of loadable extensions to `db.loadExtension()` on connect.
     *  Opt-in and security-sensitive — only honoured when `sqliteAllowExtensions` is true. */
    sqliteExtensions?: string[];
    /** SQLite only: master switch for {@link sqliteExtensions}. Off by default. */
    sqliteAllowExtensions?: boolean;
  }
}

declare module '@host/shared/dialects/connection' {
  interface ExtensionFileOptionsKeys {
    sqliteOptions: SqliteOptions;
  }
}

declare module '@host/shared/dialects/sqlSyntax' {
  interface ExtensionFormatterLanguages {
    sqlite: true;
  }
}
