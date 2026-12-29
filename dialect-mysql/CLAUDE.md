# extensions/dialect-mysql/ — MySQL and MariaDB dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-mysql'`, `label: 'MySQL'`, `kind: 'dialect'`. No native dependencies: the pure-JS `mysql2` is bundled into the worker half, so the
  package is `any`-platform.
- `shared/` — `mysqlCore` (`DialectCore`: caps, `sqlValue`, `previewBuilders`, `typeKeywords`, `isPrimaryIndex` (`PRIMARY`),
  `settingsPage`, `connectionInput.describeDetected`, and `schemaForServer`, which gives MariaDB its own schema capabilities) and
  `caps/*.ts`, the preview builder (`mysqlSqlBuilder.ts`) and its version gates (`versionGates.ts`), the value strategy (`mysqlValues.ts`) and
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
- **Database creation (`mysqlDialect.ts`):** `ensureTargetDatabase` falls back to charset default when the destination lacks the source's collation (e.g. `utf8mb4_0900_ai_ci` on 5.7 or MariaDB).

## Rules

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
