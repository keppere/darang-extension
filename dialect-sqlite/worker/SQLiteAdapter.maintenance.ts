// ──────────────────────────────────────────────
// SQLiteAdapter — file-level maintenance: online backup.
// ──────────────────────────────────────────────

import type BetterSqlite3 from 'better-sqlite3';
import type { SQLiteAdapter } from './SQLiteAdapter';

export interface SQLiteAdapterMaintenanceMixin {
  /**
   * Atomic online backup of the live database to `destPath` (better-sqlite3's `db.backup()`).
   * `database` selects which schema to copy — `main` (default) or an attached alias.
   */
  backup(destPath: string, database?: string): Promise<void>;
}

export const sqliteAdapterMaintenanceMixin: SQLiteAdapterMaintenanceMixin = {
  async backup(this: SQLiteAdapter, destPath: string, database?: string): Promise<void> {
    const sch = this.schemaFor(database);
    if (sch === 'main' && this.filePath === ':memory:') {
      throw new Error('Cannot back up an in-memory database.');
    }
    if (destPath === this.filePath) {
      throw new Error('Backup destination must be different from the source database file.');
    }
    // `db.backup()` returns a promise that resolves when the copy is complete; it works while
    // the database is in use (it's the SQLite Online Backup API). The `attached` option (missing
    // from @types/better-sqlite3) copies an attached schema instead of `main`.
    await this.requireDb().backup(
      destPath,
      sch === 'main' ? undefined : ({ attached: sch } as unknown as BetterSqlite3.BackupOptions)
    );
  }
};
