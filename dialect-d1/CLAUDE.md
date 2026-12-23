# extensions/dialect-d1/ — Cloudflare D1 dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-d1'`, `kind: 'dialect'`. No driver: the worker reaches Cloudflare's API with `fetch`, so the package is
  `any`-platform. It loads as a signed package (`rendererPackaged.ts`, `dialectsWorkerPackaged.ts`), not from the static lists; the
  SQLite-family folders it imports are bundled into it at build time (decision 13). Host footprint 0. The package test
  (`electron/extension-host/packages/d1Package.integration.test.ts`) installs the built package and queries a local mock of the API.
- `shared/` — `d1Core` (`DialectCore` with `providesConnectionNote: true`: caps, `sqlValue`, `previewBuilders`, `typeKeywords`, `isPrimaryIndex`, `settingsPage`, `connectionInput`), `caps/*.ts` (spreading `@ext/dialect-sqlite/shared/family/caps/*`).
- `main/index.ts` — `d1Main` (`DialectMain` with `liveTransaction: false`: `exportDialect`, `exportSelect`, `runFileDbOps`, `aiProfile`).
- `worker/` — `createAdapter()` (`DialectWorker`) and `D1Adapter` (composed from `.core`, `.query`, `.schema`, `.table`, `.dml`, `.trigger`, `.view`).
- `renderer/` — `d1Ui` (`DialectUi` in `index.ts`: table menu, `noUserEnums`), `d1ConnectionUi` (`DialectConnectionUi` in `connection.ts` + `sections.tsx`), `d1Icon` (`icon.tsx`), `createD1Telemetry()` (`telemetry.ts`), `d1EditorUi` (`DialectEditorUi` in `editor.ts`: `keywords.ts`, `completion.ts`), `d1ResultsUi` (`DialectResultsUi` in `results.ts`). The SQLite-family renderer helpers (`keywords.ts`, `planView.tsx`, `telemetry.ts`) come from `@ext/dialect-sqlite/renderer/family/`.

## Rules

- **Shares `@ext/dialect-sqlite/shared/family/sqliteDdlParsing.ts` and `sqliteBind.ts`** with `dialect-sqlite` (bundled into this package at build time), while keeping its own HTTP-backed trigger, view, dml, and schema mixins in `worker/`. Check `extensions/dialect-sqlite/` when changing SQLite parsing or table DDL.
- **A D1 connection is many databases**. `D1AdapterCore` keeps a map from the explorer database name to `{ account, uuid }`, and `execute(database, sql, …)` resolves the endpoint from it. **Every new D1 mixin method must pass its `database` argument to `execute`**; `D1Adapter.test.ts` ("routes every schema, table, view, trigger and row call") verifies every catalog and DML method hits the named database.
- **Integers above 2^53:** Cloudflare D1's HTTP JSON API serializes numbers upstream before Darang receives the payload, so integers outside JS safe integer range lose precision upstream (`D1Adapter` `getConnectionNote()` documents this).
- **Host fields on `ConnectionConfig`:** `accountId`, `databaseId` and `apiToken` stay on core `ConnectionConfig`, because `electron/ipc/connection.handler.ts` reads or blanks all three.
