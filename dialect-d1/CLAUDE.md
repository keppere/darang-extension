# extensions/dialect-d1/ — Cloudflare D1 dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-d1'`, `kind: 'dialect'`. No driver: the worker reaches Cloudflare's API with `fetch`, so the package is
  `any`-platform. It loads as a signed package (`rendererPackaged.ts`, `dialectsWorkerPackaged.ts`), not from the static lists; the
  SQLite-family folders it imports are bundled into it at build time (decision 13). Host footprint 0. The package test
  (`electron/extension-host/packages/d1Package.integration.test.ts`) installs the built package and queries a local mock of the API.
- `shared/` — `d1Core` (`DialectCore` with `providesConnectionNote: true`: caps, `sqlValue`, `previewBuilders`, `typeKeywords`, `isPrimaryIndex`, `settingsPage`, `connectionInput`), `caps/*.ts` (spreading `@ext/dialect-sqlite/shared/family/caps/*`).
- `main/index.ts` — `d1Main` (`DialectMain` with `liveTransaction: false`: `exportDialect`, `exportSelect` from `shared/exportRows.ts`, `runFileDbOps`, `aiProfile`).
- `worker/` — `createAdapter()` (`DialectWorker`) and `D1Adapter` (composed from `.core`, `.query`, `.schema`, `.table`, `.dml`, `.trigger`, `.view`).
- `renderer/` — `d1Ui` (`DialectUi` in `index.ts`: table menu, `noUserEnums`), `d1ConnectionUi` (`DialectConnectionUi` in `connection.ts` + `sections.tsx`), `d1Icon` (`icon.tsx`), `createD1Telemetry()` (`telemetry.ts`), `d1EditorUi` (`DialectEditorUi` in `editor.ts`: `keywords.ts`, `completion.ts`), `d1ResultsUi` (`DialectResultsUi` in `results.ts`). The SQLite-family renderer helpers (`keywords.ts`, `planView.tsx`, `telemetry.ts`) come from `@ext/dialect-sqlite/renderer/family/`.

## Rules

- **Shares `@ext/dialect-sqlite/shared/family/sqliteDdlParsing.ts` and `sqliteBind.ts`** with `dialect-sqlite` (bundled into this package at build time), while keeping its own HTTP-backed trigger, view, dml, and schema mixins in `worker/`. Check `extensions/dialect-sqlite/` when changing SQLite parsing or table DDL.
- **A D1 connection is many databases**. `D1AdapterCore` keeps a map from the explorer database name to `{ account, uuid }`, and `execute(database, sql, …)` resolves the endpoint from it. **Every new D1 mixin method must pass its `database` argument to `execute`**; `D1Adapter.test.ts` ("routes every schema, table, view, trigger and row call") verifies every catalog and DML method hits the named database.
- **There is no transaction, one request is one.** D1 refuses `BEGIN`, `COMMIT` and `SAVEPOINT`. Everything that belongs together goes through
  `executeAtomically` (a `batch`, each statement with its own values), which refuses a statement over 100,000 bytes or 100 values before
  anything is sent. Never split a change over two requests. Nothing can be asked in the middle, so an update that has to find its row is
  followed by `requireChange` (`worker/changeGuard.ts`), which fails the batch.
- **Values go through JSON made from doubles.** A number binds as a REAL and a boolean as text, so `bindStatement` (`worker/statement.ts`) writes integers
  and infinity into the statement and sends bytes as a list. An answer has integers past 2^53 rounded, infinity as null and a BLOB as a list:
  `query()` reads such a result a second time with one more column (`worker/exactRead.ts`), for a SELECT whose list can be repeated
  (`worker/selectList.ts`). Any other result names the rounded columns in `messages`, marks them `isLossy` and cannot be edited: a rounded
  key would change another row. The second read is needed for a null too, which can be an infinity.
- **`query()` reads from `/raw`**, `execute` (the catalogue) from `/query`. `/raw` names the columns of an empty result and keeps two of one name.
- **Foreign keys cannot be turned off**, so a table is rebuilt with `refillStatements` (`sqliteTableDdl.ts`): the rows wait in a second table, the table is made again under its own
  name and `defer_foreign_keys` checks the keys at the end. A key with `ON DELETE CASCADE`, `SET NULL` or `SET DEFAULT` would act on the `DROP`, so that rebuild is refused.
- **Tests:** `worker/testing/fakeD1Api.ts` is the API on a real SQLite with the limits and refusals of the live one; a fake that accepts more hides bugs. `D1Adapter.integration.test.ts`
  runs on Cloudflare when `D1_TEST_ACCOUNT_FILE` and `D1_TEST_TOKEN_FILE` name files, and deletes the database it makes.
- **Host fields on `ConnectionConfig`:** `accountId`, `databaseId` and `apiToken` stay on core `ConnectionConfig`, because `electron/ipc/connection.handler.ts` reads or blanks all three.
