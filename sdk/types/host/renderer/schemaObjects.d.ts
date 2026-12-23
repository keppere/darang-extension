/** A stored procedure's parameter list as the catalog gives it (`@in int, @out float OUTPUT`). */
declare function readProcedureArgTypes(connectionId: string, database: string, name: string, schema: string | undefined): Promise<string | undefined>;

export { readProcedureArgTypes };
