# extensions/dialect-mysql/ — MySQL and MariaDB dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-mysql'`, `label: 'MySQL'`, `kind: 'dialect'`. No native dependencies: the pure-JS `mysql2` is bundled into the worker half, so the
  package is `any`-platform.
- `shared/` — `mysqlCore` (`DialectCore`: caps, `sqlValue`, `previewBuilders`, `typeKeywords`, `isPrimaryIndex` (`PRIMARY`),
  `settingsPage`, `connectionInput.describeDetected`, and `schemaForServer`, which gives MariaDB its own schema capabilities) and
  `caps/*.ts`, the table statements (`mysqlTableDdl.ts`, `mysqlColumnDdl.ts`; `mysqlSqlBuilder.ts` is their preview) and the version gates (`versionGates.ts`), the value strategy (`mysqlValues.ts`) and
  the dump helpers (`mysqlDump.ts`).
- `main/index.ts` — `mysqlMain` (`DialectMain`: the export row reader with exact types, run-file database operations, the assistant's SQL
  profile, and `backup`: `mysqlDialect`). `main/export/` is the export strategy (`mysql.ts`, `mysqlDdl.ts`, `mysqlViewOrder.ts` for view ordering); MariaDB detection reads the connection's server version
  through `@host/main/dialects` (`connectionServerVersion`). `main/backup/` is the MySQL/MariaDB `BackupDialect` implementation (`mysqlDialect.ts`, `mysqlTableSql.ts`, `mysqlHashSql.ts`, `mysqlObjects.ts`, `mysqlServerInfo.ts`, `mysqlFitRules.ts`, `mysqlSession.ts`, `privileges.ts`), reaching the shared backup engine through `@host/main/backup`.
- `worker/` — `createAdapter()`, `MySQLAdapter` (composed from `.core`, `.schema`, `.table`, `.dml`, `.view`, `.trigger`, `.routine`,
  `.event`) and `mysqlValues.ts` (driver value decoding).
- `renderer/` — `mysqlUi` (`index.ts`: Optimize / Analyze / Check / Repair table menu, routine templates), `mysqlConnectionUi` (label
  "MySQL / MariaDB", the shared network sections), `mysqlIcon`, `MySQLProvider` (`telemetry.ts`), `mysqlEditorUi` (`keywords.ts`,
  `completion.ts`), `mysqlResultsUi`.

## Still in core

- `electron/utils/sqlExporter.ts` (value literals, keyset queries, FK sorting) and `electron/utils/exportRows.ts`, reached through
  the host module tables, and the `mysql://` / `mariadb://` parsing in `connectionString.ts`. With no connection, SQL is read as the
  core ANSI profile (`FALLBACK_DIALECT`), not as MySQL.
- The pack owns its dump rules: `shared/mysqlDump.ts` (DEFINER stripping and quoting, event DDL), `shared/mysqlValues.ts` (value
  strategy, key placeholders), `main/export/exportSelectList.ts` (the exact-type export `SELECT`) and `main/export/mysqlObjectDdl.ts`
  (view, trigger and event statements, which the export reaches through the `eventDdl` / `stripDefiner` strategy hooks). The host's
  export fallback (`commonStrategy`) is plain ANSI; DuckDB and Elasticsearch keep their own copy of the old backtick statements.

## Backup rules (`main/backup/`)

- **Write session (`mysqlSession.ts`):** `sql_mode='NO_AUTO_VALUE_ON_ZERO'`, `time_zone='+00:00'`, `foreign_key_checks=0`, `unique_checks=1`, `lock_wait_timeout=60`. Objects created from `SHOW CREATE` text run with the object's own `sql_mode` (falling back to supported modes via `setSessionSqlMode` when a newer server dropped a mode like `NO_AUTO_CREATE_USER`) and event `time_zone`, then restore the session defaults.
- **Hash row text (`mysqlHashSql.ts`):** text with `CONVERT(... USING utf8mb4)` (single collation so `CONCAT` never fails), binary and BIT as `HEX`, TIMESTAMP as `UNIX_TIMESTAMP`, geometry as WKB + SRID, and FLOAT widened as `col + 0e0`. Values are `<characters>:<text>` or `N`, joined with nothing.
- **Exact reads/writes (`rowSelectList`, `specialLiteral`, `mysqlTableSql.ts`):** BIT is read as `CAST(col AS UNSIGNED)` and written as digits; FLOAT is widened (`col + 0e0`); negative zero is written `-0e0`; TEXT-family columns are converted with `CONVERT(col USING utf8mb4)` (MariaDB JSON is LONGTEXT); `normaliseRows` turns TIMESTAMP epoch strings into UTC strings.
- **Events (`mysqlObjects.ts`):** `ENABLE` on source becomes `DISABLE ON SLAVE` on replica (`mirrorEventStatus` is its own inverse). `splitEventStatus` reads both `DISABLE ON SLAVE` and MySQL 8.2+'s `DISABLE ON REPLICA`.
- **Compatibility (`mysqlServerInfo.ts`, `mysqlFitRules.ts`):** MySQL 5.7, 8.0, 8.4, 9.x and any two MariaDB releases mirror in either direction; MySQL ↔ MariaDB is refused. `MYSQL_FIT_RULES` warns about release-specific features. `createDropProver` probes tables/views/triggers and checks `SHOW GRANTS` (`privileges.ts`) for events/routines.
- **Trigger order (`mysqlFinalize.ts`):** triggers of one event fire in the order they were made, and `SHOW CREATE TRIGGER` leaves out `FOLLOWS`/`PRECEDES`. They are listed by `ACTION_ORDER`, and those after the first difference are made again at the end of a run.
- **Hidden objects (`privileges.ts`):** the server hides triggers, events and routines from an account without the right, with no error. `unseenKindWarnings` says so in the check and in every run, also when only some are hidden. `grantsCover` honours `REVOKE` rows (`partial_revokes`): they take back a right on `*.*` only, and names are literal on such a server.
- **Size (`mysqlServerInfo.ts`):** MySQL 8 keeps table statistics for a day. The size is read with `information_schema_stats_expiry = 0` set on a reserved session and put back before it is released (`SET_VAR` does not take this variable).
- **A full table (`worker/fullTable.ts`):** error 1114 means a full server, except for a `MEMORY` table at its own limit. The worker looks at the engine and marks the first `fatal`; a table it cannot find (`/tmp/#sql...`, the dictionary) is a full server too.
- **Database creation (`mysqlDialect.ts`):** `ensureTargetDatabase` falls back to charset default when the destination lacks the source's collation (e.g. `utf8mb4_0900_ai_ci` on 5.7 or MariaDB).

## Rules

- **One builder for the table editor** (`shared/mysqlTableDdl.ts`): the SQL Code tab shows its statements and `editTable` runs them, against the
  live table read through the same functions. Never build a clause in the adapter. `worker/mysqlCatalog.ts` turns the catalog's spelling into what the
  builder writes back: a default is a bare text, a quoted literal where the bare text would read as SQL (`'NULL'`, `''`), or an expression in
  parentheses. What the editor has no field for travels as SQL: `ColumnInfo.attributes` (`INVISIBLE`, a MariaDB column's `CHECK`), `onUpdate`,
  `IndexInfo.createOptions` (parser, comment, `INVISIBLE`, `IGNORED`), `TableInfo.tableOptions`; a definition without them keeps the live ones.
  `MySQLAdapter.tableRoundTrip.integration.test.ts` proves it; run it on MySQL and MariaDB.

- **After a refused save the server is as it was; after a good one only what the user changed is different.** The name of the edited object comes
  as `originalName` (none for a new one, whose name must be free: a plain `CREATE`, so that the server refuses a taken one; views too).
  `MySQLAdapter.objectSave.integration.test.ts` and `MySQLAdapter.objects.integration.test.ts` prove it; run them on MySQL and MariaDB.
  - Triggers and routines go through `worker/mysqlObjectSave.ts` only. MariaDB replaces one in a single step (`CREATE OR REPLACE`). MySQL cannot, so
    the new `CREATE` is tried under a random temporary name before the old object goes. A rename makes the new one before it drops the old.
  - They keep the `sql_mode`, client character set, collation, time zone and `DEFINER` they were made with. A character set that would garble the text
    (the driver sends UTF-8) gives way to the session's. Read names in DDL with `shared/mysqlIdent.ts`: under `ANSI_QUOTES` they stand in `"…"`.
  - `SHOW CREATE TRIGGER` leaves out the place among the triggers of its event: `PRECEDES <the next one>` puts it back, in a restore too.
  - A dropped routine loses its grants, and a renamed view leaves them behind: `worker/mysqlGrants.ts` gives them back, and what it cannot read or
    give back goes to the user as a warning (`ObjectSaveResult`).
  - An event is saved, renamed or both by one `ALTER EVENT`, an edited view by one `CREATE OR REPLACE VIEW`. A renamed view gets its grants after the
    old one is dropped: they outlive a view, so a refused drop would leave them.
  - Two names that differ in case alone are one name for a routine and an event, and two for a trigger on MariaDB with `lower_case_table_names=0`
    (a file each). The catalog finds either: order by `exactNameFirst`.
  - `SHOW CREATE` escapes the backslashes of a comment even for a routine under `NO_BACKSLASH_ESCAPES`. A definition
    stays as printed for the editors and the export, which run it under the default mode; the save writes the comment for the mode (`commentForMode`).
  - Each statement goes to the server alone (`runOnOwnConnection`), never through `queryCompound`: with several allowed, the half of a body behind a
    `;` runs at once and the first half becomes the object.
- **A geometry is text in the grid** (`worker/geometry.ts`, by the `typeCast` of `userQueryOptions`): `SRID=4326;POINT(10 20)`, the SRID left out when
  0, in the axis order `ST_AsText` uses, which on MySQL 8 depends on the SRID (`readLatLongSrids`). `mysqlGeometrySql` turns that text into
  `ST_GeomFromText(…)` for the save, the preview and the exports; any other text goes to the server as it is.
  MariaDB reads a wrong shape as NULL without an error, so `MySQLAdapter.dml.ts` asks first and refuses the save.
- **A statement of Run SQL File is sent with the bytes of the file** (`worker/fileStatement.ts`): a dump holds a BLOB as raw bytes, and the driver
  would write the rest in the character set of a `SET NAMES`. Nothing in such a statement is rewritten or split (`QueryExecOptions.isFileText`):
  the runner has split it, by the `sql_mode` of the file's session (`backslashRule` in `main/index.ts`).
- **`USE` moves the tab.** `worker/tabSessions.ts` reports `sessionDatabase`, and the rows of that result are edited in that database.
- **An executable comment (`/*! … */`, MariaDB's `/*M! … */`) is a statement.** `unwrapExecutableComments` (`@core/sql/executableComments`) opens it for
  the risk check, and Run SQL File sends it: a dump keeps its settings, views and triggers in them.
- **An error above 1899 on MariaDB is shown by number only**: the driver names it from MySQL's list, where it means something else.
- **Integration tests:** `MySQLAdapter.*.integration.test.ts` here need `MYSQL_TEST`. Tests that drive the adapter through core handlers
  stay in core (`electron/ipc/mysql*.integration.test.ts`, `electron/services/backup/BackupRunner*.integration.test.ts`).
- **Unit tests:** `main/backup/*.test.ts` run in CI.
- The MySQL dump rules in `electron/CLAUDE.md` (Export) still apply to `main/export/`.
- **A transaction or a setting stays with its tab** (`TabSessions` of `@host/worker/tabSessions`; `worker/tabSessions.ts` is its `mysql2` driver). A
  statement with a `sessionKey` runs on any pooled connection; when it leaves a transaction open, or something `leavesSessionState` knows (`SET`, a
  variable, a temporary table, a lock) or an insert id, its tab keeps that connection until the tab closes or nothing is left on it. Such a statement
  never runs on another connection (not in a grid save, not on the one for compound DDL), and stopping it (row limit, cancel) reads it to its end
  after a `KILL QUERY`: closing the connection would roll the transaction back. `mysql2` drops the transaction flag of most answers, so `DO 0` asks
  for it after each statement. `MySQLAdapter.tabSessions.integration.test.ts` checks it live.
