interface ReadOnlyQuery {
    connectionId: string;
    database?: string;
    sql: string;
    /**
     * What a named placeholder of the query stands for. It is bound, and never written into the query. `null` is NULL, and
     * nothing means that there is no such value.
     */
    valueFor?: (name: string) => string | null | undefined;
    maxRows: number;
    signal?: AbortSignal;
}
interface ReadOnlyRows {
    columns: string[];
    /** What the driver calls each column's type. */
    types: string[];
    /** Aligned to `columns`. */
    rows: unknown[][];
    /** There were more than `maxRows`. */
    isCut: boolean;
}

/**
 * Runs a query that only reads on a saved connection, opening it when it is not. Values are bound to its named
 * placeholders. Rejects when it could write, when a placeholder has no value, and when `signal` aborts.
 */
declare const runReadOnlyQuery: (query: ReadOnlyQuery) => Promise<ReadOnlyRows>;

export { runReadOnlyQuery };
export type { ReadOnlyQuery, ReadOnlyRows };
