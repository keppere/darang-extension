/**
 * A table an extension keeps in the local database (`darang.db`), docs/EXTENSIONS_PLAN.md §3.8. Declared statically
 * on the `MainExtension`, so `LocalDatabase` creates it when it opens, before any handler or purge can run.
 */
export interface LocalTableDef {
  name: string;
  /** `CREATE TABLE IF NOT EXISTS <name> (…)` and its indexes. Runs on every open, so it is idempotent. */
  ddl: string;
  /**
   * Rows that belong to a saved connection: deleted with it (`SealedConnectionStore.remove`) and purged with every
   * connection on a master-key reset (`MasterKeyService`). `column` holds the connection id; `userScoped` says the
   * table has a `userId` column, so a delete removes only the owner's rows.
   */
  purgeWithConnection?: { column: string; userScoped: boolean };
}
