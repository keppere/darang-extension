# extensions/dialect-mssql/ — SQL Server dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-mssql'`, `label: 'SQL Server'`, `kind: 'dialect'`. Loads as a signed package; tedious, tarn and `@azure/identity`
  (pure JS) are bundled into the worker half, so the package is `any`-platform.
- `shared/` — `mssqlCore` (`DialectCore`: caps, `sqlValue`, `previewBuilders`, `typeKeywords`, `isPrimaryIndex` (`PK__…` or the catalog
  flag), `settingsPage`, `connectionInput.parseUri` (JDBC and ADO.NET, `connectionStrings.ts`, also `parseMssqlServer` for
  `host\instance,port`) and `describeDetected`), `caps/*.ts`, the value strategy (`mssqlValueStrategy.ts`), the sql_variant literal
  builder (`mssqlVariant.ts`) and the version gates (`mssqlVersionGates.ts`). The DDL builder and preview are `shared/mssqlDdl.ts`; its index rule
  is the table editor's `isIndexDefinable`.
- `main/index.ts` — `mssqlMain` (`DialectMain`: the export row reader with exact types, run-file database operations on `master` with no
  `USE`, the assistant's T-SQL profile). `main/export/` is the export strategy (`mssql.ts`, `mssqlDdl.ts`, `mssqlDump.ts`) and the exact-type
  export select list (`mssqlExportSelect.ts`).
- `worker/` — `createAdapter()` and `MSSQLAdapter` (tedious with a tarn pool, Entra ID through `@azure/identity`).
- `renderer/` — `mssqlUi` (`index.ts`: Update Statistics / Rebuild / Reorganize / DBCC CHECKTABLE menu on `[schema].[table]`, default
  `dbo`; routine templates; "Exec…" with named parameters, `mssqlExec.ts`, reading a missing signature through
  `@host/renderer/schemaObjects` by dynamic import), `mssqlConnectionUi` (the shared network sections from `createNetworkSections` with
  `mssqlNetworkExtras` in `connectionFields.tsx`: sign-in methods, credential labels, the `host\instance` split, TLS and Advanced fields), `mssqlIcon`, `MssqlProvider` (`telemetry.ts`), `mssqlEditorUi`,
  `mssqlResultsUi` (showplan XML with estimated and actual plans, `insertScript.ts`).

## Host code it relies on

- Host footprint 0 and no SQL Server-only host module. The sequence editor's T-SQL is `renderer/mssqlSequence.ts`
  (`DialectUi.sequenceStatements`). Generic host code it relies on: T-SQL statement scanning (`core/sql/`, the
  `cursorStatementScanner` capability, now dialect-parameterised), the showplan viewer (`showplan-xml` plan kind, `normalize/mssqlPlan.ts`),
  `mssqlOptions` on `ConnectionConfig`, and `WorkerProxyAdapter.getDefaultSchema`.

## Rules

- **Integration tests:** `MSSQLAdapter.*.integration.test.ts` here need `MSSQL_TEST_HOST` (lab container `darang-uat-mssql`, 1433; the
  values are in `.env`) and the seed `e2e/uat/agent-uat/seed/mssql.sql`.
  Tests that drive the adapter through core handlers stay in core (`electron/ipc/mssql*.integration.test.ts`,
  `electron/ipc/export.handler.mssql.integration.test.ts`).
- The menu and results registries load at module scope (and in Node): anything that reaches the IPC bridge is imported dynamically.
- **Values are exact.** `worker/mssqlExactRead.ts` replaces the driver's `readValue`, which every row parser calls: a decimal or money value is a
  number only when a JavaScript number shows the same digits, else text, and a datetimeoffset keeps its offset. A key of those types is compared as
  `CAST(@__pN AS <declared type>)` (`keyMatch`), because the driver would round it again when it binds it.
- **A save keeps what the editor does not show.** `worker/mssqlModule.ts` reads the stored text of a view or trigger (comment before `CREATE`, column
  names, `WITH` options, `NOT FOR REPLICATION`). The server drops the indexes of an altered view, so the save makes them again. A rename, the new text
  and what follows run in one transaction (`runAtomically`). Default constraints keep their names.
- **An export writes the collation of every text column**, also the default one: a `VARCHAR` column holds only the characters of its code page, and
  the server turns the others into `?` without an error. In a copied INSERT the exact number types are text in every row (`insertScript.ts`).
