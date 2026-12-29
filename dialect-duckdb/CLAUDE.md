# extensions/dialect-duckdb/ — DuckDB dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-duckdb'`, `kind: 'dialect'`, `nativeDependencies: ['@duckdb/node-api']`.
- `shared/` — `duckdbCore` (`DialectCore`: caps, `sqlValue`, `previewBuilders`, `typeKeywords`, `isPrimaryIndex`, `settingsPage`, `connectionInput`, `nativeImportEmptyFileErrorCode`), `caps/*.ts`, `duckdbConfig.ts` (`DuckdbOptions` merged onto `ConnectionConfig`, pure `fileExists` injection), `duckdbConnectionString.ts`, `duckdbErrors.ts`, `duckdbTableDdl.ts`, `duckdbSqlBuilder.ts`.
- `main/index.ts` — `duckdbMain` (`DialectMain`: `exportDialect`, `exportSelect`, `runFileDbOps`, `aiProfile`, `validateBeforeTest`).
- `worker/` — `createAdapter()` (`DialectWorker`) and `DuckDBAdapter` (composed from `.core`, `.query`, `.schema`, `.ddl`, `.dml`, `.table`, `.export`, `.import`, `.unsupported`).
- `renderer/` — `duckdbUi` (`DialectUi` in `index.ts`: menus, `readUserEnums`), `duckdbConnectionUi` (`DialectConnectionUi` in `connection.ts`: picker card, dialog sections), `duckdbIcon` (`icon.tsx`), `DuckDBProvider` (`telemetry.ts`), `duckdbEditorUi` (`DialectEditorUi` in `editor.ts`: keywords, completion), `duckdbResultsUi` (`DialectResultsUi` in `results.ts`: `DuckdbQueryPlan`, insert script).

## Rules (from the Phase 0 spike and the first adapter tests)

- **One `DuckDBInstance` per adapter, and one open result per connection.** A second instance of a file in one process
  opens without any error and then fights over it. A connection with an open streaming result rejects the next statement
  ("Resource In Use"). `ConnectionLock` queues work per connection (`main` for the user's session, `meta` for catalog reads);
  background and read-only runs get a connection of their own. A query cancelled while it is still queued must never start.
- **DuckDB errors have no code.** `shared/duckdbErrors.ts` is the only place that reads their wording. The driver wraps some
  ("Failed to extract statements: Parser Error: …"), so match on the text after the wrapper and give every class a stable
  `err.code` (`DUCKDB_LOCKED`, `DUCKDB_NOT_A_DATABASE`, `ECANCEL`…). Everything downstream matches the code.
- **Read values through the JSON converter, not `getRowsJS()`** (it turns DECIMAL into a number and temporals into `Date`),
  and fix up what it gets wrong: it stringifies every BIGINT/HUGEINT (even `1`), and a BLOB's text form cannot be turned back
  into bytes. `worker/duckdbValues.ts` handles both; add new cases there with a test per type.
- **A read-only transaction is not read-only execution by itself.** `BEGIN TRANSACTION READ ONLY` refuses database
  writes but still allows `COPY … TO <file>`, `ATTACH` (creates a file), `INSTALL`, `LOAD`, `SET`, `EXPORT DATABASE`,
  `CREATE SECRET` and file readers. In `worker/DuckDBAdapter.query.ts`, the read-only branch therefore enforces
  `verifyDuckDBReadOnly(conn, sql)` before beginning the transaction: it asks DuckDB's engine to extract statements and
  inspects the AST (`json_serialize_sql`) to refuse any file, network, secret, environment or session access. AI tools
  and dashboards are additionally guarded by `core/sql/readOnlySqlGuard.ts` before reaching the adapter.
- **An empty file is not a DuckDB database.** Never pre-create one; a new database is the first `DuckDBInstance.create` on a
  path that does not exist. `connection:test` (`main/index.ts` `validateBeforeTest`) must not create it either.
- **`duckdb_schemas().internal` is true for a user's own `main`.** Filter system objects by name and `database_name`.
  `duckdb_constraints()` also lists every NOT NULL, and an FK's `referenced_table` has no schema (read it from `constraint_text`).
- **`ALTER TABLE` refuses nearly everything once an index or foreign key depends on the table** (even `RENAME TO` and an added
  NOT NULL column), so `editTable` rebuilds the table in one transaction: scratch copy, drop, create, copy back. The plan is
  `shared/duckdbTableDdl.ts`, shared with the editor's SQL preview; change it there, never in the adapter alone.
- **DuckDB discards the name of a FOREIGN KEY or CHECK.** Don't compare or promise constraint names.
- **Grid editability is parsed from the SELECT** (`worker/duckdbEditSource.ts`), because the driver reports no column origin. Only one
  table with plain columns qualifies; widening it risks writing to the wrong row. Which table a name means depends on the connection
  (`USE`, the search path, temporary tables), so `worker/duckdbRowOrigin.ts` asks the connection that ran the query and puts the
  answer on the fields. `buildEditabilityContext` reads only that. Values from the grid are cast to the column's type in SQL.
- **A query tab has a connection of its own** (`worker/duckdbTabSessions.ts`) with its own transaction, `USE` and temporary tables.
  Grid saves, the editors and the tree use `main`. An invalid statement aborts an open transaction, and only `ROLLBACK` ends that:
  run nothing else before it.
- **MAP and UNION go through JSON both ways** (`shared/duckdbNestedValue.ts`): a MAP is an object, a UNION is `{tag, value}` in the grid
  and `{<tag>: value}` in the JSON the engine casts. Their text form cannot be cast back. The engine reads no MAP with
  nested keys (`MAP(INTEGER[], …)`) from JSON, so that one is a list of `{key, value}`, written with `map_from_entries`. Saves and the
  grid's INSERT script both take their SQL from `nestedValueCast`.
- **A rebuild carries what the editor does not show:** collations, index comments, whole type text of nested lists. A renamed column is
  put into checks, generated columns and index expressions by `shared/renamedColumns.ts`. A foreign key of the table to itself only
  sees rows of earlier statements, so those rows are copied back level by level.
- **`CREATE OR REPLACE VIEW` drops the comment.** A view is saved in one transaction from its stored text, with `ALTER VIEW … RENAME` for
  a new name.
- **Native file export is `exportNative`** (`worker/duckdbNativeExport.ts`, channel `export:native`): `COPY … TO` for a table, view or one
  query, `EXPORT DATABASE` for a folder. A request's paths and names are escaped in the builder, never concatenated; a table or query
  runs read-only. `COPY` reports its rows as `affectedRows`. The SQL dump and live transfer are not wired (`supportsSchemaExport`
  is false) until the sequence capability exists, because a DuckDB table's `nextval('seq')` default needs its sequence in the dump.
- **Native file import is `importNative`** (`worker/duckdbNativeImport.ts`, channel `import:native`): `CREATE TABLE … AS SELECT * FROM
read_csv|read_parquet|read_json(path)` or `INSERT … BY NAME SELECT …`, one statement, so a bad row leaves the table as it was. The
  format comes from the extension and an unknown one is refused. The types DuckDB guesses can change a value, so
  `DuckDBAdapter.import.ts` names some: whole numbers beyond 64 bits (JSON), decimals of more than 15 digits (a new table from CSV), and
  text, MAP and UNION columns of the table a JSON file is appended to. A fraction in JSON always goes through a DOUBLE: a warning says so. This is the user naming a file in a native dialog; the AI and
  dashboard guard still refuses the same readers (`fileAccess`). `data:import-file` is SQLite's text importer, not this.
- **Sessions run in UTC** (`SET TimeZone`), extensions never auto-install unless the connection asks, and community
  extensions never load. When extension installs are off, explicit `INSTALL` and `FORCE INSTALL` statements are refused
  by the adapter before the engine sees them; `LOAD` remains allowed.
- **The binary is one optional npm package per platform.** `electron-builder.yml` excludes every other platform's package
  with an extglob (a later pattern cannot re-include), and `publish.yml` installs both macOS ones with
  `scripts/install-native-binding.mjs`. After changing either, run `npx electron-builder --linux dir --x64` and check that
  `duckdb.node` and `libduckdb.so` are in `app.asar.unpacked`.
