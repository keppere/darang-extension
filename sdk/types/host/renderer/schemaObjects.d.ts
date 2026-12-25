/** What to refresh: a whole connection, one database, or one schema of it. */
interface RefreshScope {
    connectionId: string;
    database?: string;
    schema?: string;
}
/**
 * What every "Refresh" in the app does: forget what was read from the server and show what it has now.
 *
 * The caches of table lists, columns, the tree and the search index all listen to `schema-changed`, so the
 * event is what reaches them (and the other windows). What no listener covers is refreshed here: the cached
 * database list, and the tabs that hold a copy of a table's structure.
 */
declare function refreshSchema(scope: RefreshScope): Promise<void>;

/**
 * Drops a database after the user types its name, and forgets it everywhere the app remembers it. Resolves to whether
 * it is gone; a failure is shown here.
 */
declare function confirmAndDropDatabase(connectionId: string, database: string): Promise<boolean>;

/** A stored procedure's parameter list as the catalog gives it (`@in int, @out float OUTPUT`). */
declare function readProcedureArgTypes(connectionId: string, database: string, name: string, schema: string | undefined): Promise<string | undefined>;

export { confirmAndDropDatabase, readProcedureArgTypes, refreshSchema };
export type { RefreshScope };
