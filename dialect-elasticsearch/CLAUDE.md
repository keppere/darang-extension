# extensions/dialect-elasticsearch/ — Elasticsearch dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-elasticsearch'`, `label: 'Elasticsearch'`, `kind: 'dialect'`. No native dependencies: the pure-JS
  `@elastic/elasticsearch` client is bundled into the worker half, so the package is `any`-platform. It loads as a signed package
  (`rendererPackaged.ts`, `dialectsWorkerPackaged.ts`), not from the static lists.
- `shared/` — `elasticsearchCore` (`DialectCore`: caps, the generic `sqlValue`, a bare `CREATE TABLE` preview builder,
  `typeKeywords` (mapping field types), no primary index, `settingsPage`, `connectionInput.detectPaste` (a plain `http(s)://` address in the picker's paste box), `describeDetected`, `readOnlyGuard` for ES|QL, `queryModeLineCommentPrefixes`, `parameterlessQueryModes`; its introspection log is the
  core `SHOW …` form) and `caps/*.ts`.
- `main/index.ts` — `elasticsearchMain` (`DialectMain`: the common export strategy, an export reader that reads `*` through the driver's
  cursor (`pagedByDriver`), the default run-file operations, the assistant's profile).
- `worker/` — `createAdapter()` and `ElasticsearchAdapter` (SQL, ES|QL and DSL query modes).
- `renderer/` — `elasticsearchUi` (`index.ts`: View Index Mapping / Settings and Refresh / Flush / Clear Cache / Force Merge / Stats, all
  in DSL mode; no routines), `elasticsearchConnectionUi` (connection and TLS sections only), `elasticsearchIcon`, `ElasticsearchProvider`
  (no telemetry), `elasticsearchEditorUi` (the SQL keyword catalog and completion), `elasticsearchResultsUi` (plan view kind `dsl-translation`),
  and `elasticsearchQueryModes` (`queryModes.ts`: ES|QL & Query DSL keyword catalogs, tokenizers, Monaco completion/hover, DSL block console parser/formatter, risk/confirm/sort helpers, lazy `DslJsonEditor`, and lazy `DslTranslationView`).

## Still in core

- Host footprint 0: no host file names Elasticsearch, and ES|QL / Query DSL query-mode tooling lives in this package behind the renderer `queryModes` contribution point and `DialectCore` capabilities. Remaining references in host `shared/types/` / `src/extension-host/documentKinds.ts` are shared `QueryMode` / widget mode unions.

## Rules

- **Integration tests:** `ElasticsearchAdapter.*.integration.test.ts` here need `ES_TEST_PORT` (the lab container `darang-es` listens on
  19200); the expert suite dials `127.0.0.1:9200` and needs a seeded cluster named `darang-cluster` (it skips when nothing answers). Tests that drive the adapter through core stay in core
  (`electron/ipc/elasticsearch.params.integration.test.ts`, `electron/services/transfer/streamTableRows.elasticsearch.integration.test.ts`).
  The package test (`electron/extension-host/packages/elasticsearchPackage.integration.test.ts`, `ES_TEST_PORT`) installs the built
  package and queries the lab cluster through its worker.
