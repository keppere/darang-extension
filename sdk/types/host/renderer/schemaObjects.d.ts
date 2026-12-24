/**
 * Drops a database after the user types its name, and forgets it everywhere the app remembers it. Resolves to whether
 * it is gone; a failure is shown here.
 */
declare function confirmAndDropDatabase(connectionId: string, database: string): Promise<boolean>;

/** A stored procedure's parameter list as the catalog gives it (`@in int, @out float OUTPUT`). */
declare function readProcedureArgTypes(connectionId: string, database: string, name: string, schema: string | undefined): Promise<string | undefined>;

export { confirmAndDropDatabase, readProcedureArgTypes };
