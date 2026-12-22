/**
 * `relational`: rows addressed by primary key and written with SQL DML.
 * `document`: documents addressed by `_id`.
 * `none`: query results are not table-editable in the grid (e.g. key-value command replies).
 */
export type RowModel = 'relational' | 'document' | 'none';

/**
 * Query modes registered by the host and installed dialect packs (merged via
 * `declare module '@host/shared/dialects/queryExecution'`). The host declares only `'sql'`.
 */
export interface ExtensionQueryModes {
  sql: true;
}

/** How a query tab's text is interpreted. Open to ids registered by dialect packs. */
export type QueryMode = Extract<keyof ExtensionQueryModes, string>;

/** How an execution plan is requested.
 *  - `statement`: the plan is a result set of `<prefix> <query>` run through the normal execute path.
 *  - `showplan`: the plan comes from the dedicated `query:plan` channel (SQL Server Showplan XML).
 *  - `none`: the dialect has no plan to show. */
export type QueryPlanStrategy =
  { kind: 'statement'; prefix: string } | { kind: 'showplan' } | { kind: 'none' };

/**
 * What a dialect lets a person do when they run a query and edit its result. Pure data: the main
 * process (`electron/ipc/data.handler.ts`, `query.handler.ts`) reads it too, so nothing here may
 * touch React, the DOM or a store.
 */
export interface QueryExecutionCapabilities {
  /** `relational`: rows are addressed by primary-key columns and written with SQL DML.
   *  `document`: rows are documents addressed by `_id`, written with versioned (seq_no / primary_term)
   *  index requests, and shown with document wording. */
  rowModel: RowModel;
  /** The modes a query tab can switch between, in the order the switcher shows them. */
  queryModes: readonly QueryMode[];
  /** The mode a new tab starts in. Always one of `queryModes`. */
  defaultQueryMode: QueryMode;
  queryPlan: QueryPlanStrategy;
  /** After a save the edited cells are read back, because the server may store another value
   *  (rounding, triggers, computed defaults). */
  rowRefetchAfterSave: boolean;
  /** The database name an engine's result metadata and execution log carry in place of the connection's
   *  own database name, because it reports its schema there (file engines: always `main`, never the file
   *  name). Null when the name is the database's own. */
  resultDatabaseAlias: string | null;
  /** A tab keeps one pinned connection session, so a transaction it opens stays open across runs
   *  and closing the tab must ask whether to commit it. */
  pinnedSessionTransactions: boolean;
}
