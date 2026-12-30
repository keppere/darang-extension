# extensions/dialect-postgresql/ — PostgreSQL dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-postgresql'`, `kind: 'dialect'`. No native dependencies: the pure-JS `pg` is bundled into the worker half
  (its optional `pg-native` stays an unresolved lazy `require`), so the package is `any`-platform. It loads as a signed package
  (`rendererPackaged.ts`, `dialectsWorkerPackaged.ts`), not from the static lists.
- `shared/` — `postgresqlCore` (`DialectCore`: caps, `sqlValue` with array columns, `previewBuilders`, `typeKeywords`, `isPrimaryIndex`
  (`*_pkey`), `settingsPage`, `connectionInput.describeDetected`), `caps/*.ts`, `postgresTableDdl.ts` and `postgresColumnDdl.ts` (the statements of a
  table save), `postgresSqlBuilder.ts` (the SQL Code tab, which shows them),
  `postgresTypeParsing.ts` and `postgresDefaultValue.ts` (`format_type` parsing and default-cast stripping, used by the caps, the builder
  and the adapter), `postgresVersionGates.ts` (table-editor features by server version), `psqlConnect.ts` (psql `\c` / `\connect`).
- `main/index.ts` — `postgresqlMain` (`DialectMain`: the export row reader that reads date/time columns as text, run-file database
  operations, the assistant's SQL profile, and `backup`: the mirror's `BackupDialect` in `main/backup/`, which uses the engine only
  through `@host/main/backup`, with its release-fit rules in `pgFitRules.ts`). `exportDialect` is `main/export/postgresql.ts` (`postgresqlStrategy`, with its table, sequence, custom-type and materialized-view DDL
  in `postgresqlDdl.ts`, `postgresqlSequences.ts` and `postgresqlTypes.ts`; materialized-view DDL and refresh, the view dependency sort and the
  PG→MySQL type map in `postgresqlExportSql.ts`, the refresh reached through the `refreshMaterializedViewSql` strategy hook).
- `worker/` — `createAdapter()` and `PostgreSQLAdapter` (composed from `.core`, `.schema`, `.table`, `.dml`, `.view`, `.trigger`,
  `.function`, `.type`, `.role`, `.rls`, `.extension`, `.event`, `.session`) and `pgValues.ts`.
- `renderer/` — `postgresqlUi` (`index.ts`: Vacuum / Analyze table menu, routine templates), `postgresqlConnectionUi` (the shared network
  sections from `@host/renderer/connectionDialog`), `postgresqlIcon`, `PostgreSQLProvider` (`telemetry.ts`), `postgresqlEditorUi`
  (`keywords.ts`, `completion.ts`: enum labels from the schema store's cache through `@host/renderer/sqlCompletion`), `postgresqlResultsUi`.

## Still in core

- Host footprint 0: no host file names PostgreSQL. Still generic host code that PostgreSQL relies on: the explain view
  (`VisualExplain` and its JSON plan normalizer, view kind `json-tree`, shared with MySQL), the `pg` driver value types in
  `formatSqlValue`, and the `postgres://` parsing in `connectionString.ts` (read through `connectionStringProtocol`).

## Rules

- **The SQL Code tab and the save take their statements from one place**, `shared/postgresTableDdl.ts`: the adapter once had its own copy, which
  left out the WHERE of a partial index. A new clause goes there, never into the adapter.
- **Integration tests:** `PostgreSQLAdapter.*.integration.test.ts` here need `POSTGRES_TEST`. Tests that drive the adapter through core
  handlers or services stay in core (`electron/ipc/postgresql.integration.test.ts`, `electron/services/backup/BackupRunner.postgres*`) and import the
  adapter from `worker/`, which only `electron/**/*.integration.test.ts` may do.
- The adapter imports nothing from `electron/` but `@host/worker/*`; the export code logs through `@host/main/log`. The
  package test (`electron/extension-host/packages/postgresqlPackage.integration.test.ts`) installs the built package and queries
  the lab server through its worker. A new adapter method called from a handler still needs its
  `WorkerProxyAdapter` wrapper (`electron/CLAUDE.md`).
- **A transaction or a setting stays with its tab** (`TabSessions` of `@host/worker/tabSessions`; `worker/tabSessions.ts` is its `pg` driver). A statement with a `sessionKey` runs on any pooled client; when it
  leaves a transaction open, or something `leavesSessionState` knows (`SET`, a temporary table, an advisory lock), its tab keeps that client
  until the transaction ends or the tab closes. A client never goes back to the pool in a transaction: a save in another tab once committed the
  open transaction of a query tab. `tabSessions.integration.test.ts` checks it live.
- **Every client has an `'error'` listener from the moment it connects** (`getPoolForDatabase`). `pg-pool` listens to idle clients only: a
  checked-out one whose connection dropped between two statements raised an uncaught error and ended the whole worker.
- **Read `getTransactionStatus()` only after the server is done.** `pg` rejects a failed statement before the "ready" message that carries the new
  status, so right after an error the status is the old one, and a `COMMIT` sent then is a silent rollback. `awaitStatus` waits for it.
- **A trigger is known by its table** (`triggerNamesPerTable`): two tables of a schema can each have an `audit`. Every call passes the table; without it the
  adapter takes a trigger only when it is the one of that name, and else names the tables. `createTrigger` never drops: the server refuses a taken name.
  `PostgreSQLAdapter.triggerByTable.integration.test.ts` checks it live.
