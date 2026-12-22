# extensions/ — feature extension folders

## Folder layout

Each feature lives in one folder `extensions/<id>/` (`@ext/<id>/*`), split by process so main,
worker and renderer bundles never pull each other's dependencies:

- `manifest.ts` — exports `manifest` (`id` must match the folder name, plus `label`).
- `shared/` — process-neutral code (no React, Node, Electron, `@renderer/*` or `@electron/*`).
- `main/index.ts` — exports the `MainExtension` (`activate` / `deactivate`).
- `worker/` — worker entry or database adapter.
- `renderer/index.ts` — exports the `RendererExtension` (`activate`) and UI modules.
- `CLAUDE.md` — folder rules specific to this extension.

A connection-kind extension whose Node code runs in several processes (SSH: main, its own utility process, the DB tunnel)
keeps all of it in `main/` and has no `worker/` half, since `main/` and `worker/` may not import each other. Its
utility-process entries are listed in the manifest's `workers` (output name → file) and the DB worker's tunnel openers in
`dbTunnelOpeners` (tunnel provider id → file exporting `openWorkerTunnel`). A packaged extension's build bundles both against the
**worker** host module table (`workers/<name>.mjs`, `db-tunnels/<id>.mjs`), so files they reach import only what that table has
(`@electron/utils/log`, `keyPath`, `privateEndpoint` and `@shared/utils/*` are in both the main and worker tables); a built-in
one's workers are built by `electron.vite.config.ts`. Optional native add-ons a driver only tries (`cpu-features`, `*.node`) are
left out of a package, which stays `any`.

An extension's tables in the local database are `localTables` on its **manifest** (in its `shared/localTables.ts`; created when
`LocalDatabase` opens, before activation, and copied into a package's signed manifest). A table keyed by a saved connection sets
`purgeWithConnection` (`column`, `userScoped`), which `SealedConnectionStore.remove` and `MasterKeyService`'s reset read, so its
rows never outlive the connection. Main reads them, with `connectionKinds`, through
`electron/extension-host/packages/declarations.ts` (built-in manifests plus loaded packages).

## Tab kinds

A `TabKindDef` may decide `pinned` and `persisted` per tab (a function of the payload: a live tool is pinned and unsaved), draw
its `icon(payload)` from the payload, and be `sticky` (the section's own tab: opened first in its section without focus, never
closed by the user, never saved; `dropTabs` removes it with its section). It may also give `sectionKey(payload)` (the sidebar section its tabs are listed under), `onClosed` (put away what
the tab held), `hidesDatabaseConsole`, `unsavedEdits` (what closing the tab would throw away), a `statusBar` view, `scope`, `mountsInBackground`, `ownsSave`, and `migrateV1` for tabs saved with an old flag. An extension's own
modules work on tabs through `@host/renderer/tabs` (open, focus, list by kind, read and update a payload, rename, close) and
register one close guard with `ctx.tabs.guardClose`. Tests activate an extension with `@host/renderer/testing/activateForTest`.

## Connection kinds

A non-database kind (SSH, Kubernetes) is a set of runtime registrations, like a dialect pack. Its id is a `RemoteKindId` (any string); nothing in the host names one. One complete pack object per process,
registered **first** in `activate` (the AI action handlers and anything else that reads the kind come after):

- `KindCore` (`@host/shared/kinds/core`, in the kind's `shared/kindCore.ts`): `order` (the place in every host list; unique,
  since packages activate in id order), `words` (how the assistant names it), `navigatorRoot`, `ai` (the actions that open its
  pages, merged into `RemoteAppActionMap` by its `shared/ai.ts`; their prompt line; the settings the assistant may change) and
  `shellClassifiers` (`kubectl`). Main, the renderer and `shared/` read it through `@host/shared/kinds/registry`
  (`installedKinds()`, `kindCore`, `kindWords`, `kindShellClassifier`), always at call time: never build a module-scope list
  from it (`actionCatalog()`, `aiSettableSettings()` and `allSettings()` are memoized per kind set instead).
- Main: `ctx.kinds.register({ core })` (`KindMainPack`); its sessions, tunnels and assistant access and tools stay `ctx.ipc`,
  `ctx.tunnels` and `ctx.ai` registrations. A tool's `connection` argument is `connectionProperty(kind, words)`, given its own
  words, since the tools module may load before anything else.
- Renderer: `ctx.kinds.register(pack)` with a `KindRendererPack` (`@host/renderer/kindPacks`, exported from the kind's
  `renderer/index.ts`): `input` (label, icon, what the picker's paste box makes of a text, the assistant's draft fields),
  `connectionKind` (the dialog descriptor, `loadSaved`, extra picker cards), `items` (`KindItemsDef`: `getItems` / `subscribe`,
  `load`, `setProjects`; read with `useSyncExternalStore` through `src/hooks/useExtensionKindItems.ts`; an item's `matches` is
  Home's search, built with `@host/renderer/homeSearch`), `homeResource` (the `Card` and connected-first order),
  `sidebarSection` (the section-key `prefix` its tab kinds' `sectionKey` uses, a `useHeader` hook, open and menu items; the host
  draws the row and closes a section's tabs in one call, so the close guards ask once), optional `navigatorRoot` (when
  `core.navigatorRoot`: `open`, item and root menus; an item row is level `host` with kind `<kind>-host`), optional `launcher`
  (`LauncherKindDef` hooks: home results, the Explorer's section, the Schema app's picker and tree; `src/launcher/launcherKinds.ts`
  calls them once per kind, a fixed list since every kind registers before the first render), optional `tunnelSource` (the
  Tunnel section's option, start value, `Fields`, `summary`, and what discarding a connection offers for items made with
  `ctx.createItem`), `settingsPages` (`SettingsPageDef`: its own lazy `Component`, or settings the window draws, searches and
  resets like the app's) and `appWindows` (lazy windows over the app by id, opened with `showAppWindow`).
- The host reads packs through `kindRendererPacks()` (by `core.order`) and `kindRendererPack(id)`; a kind that is not installed
  is simply absent (its saved rows stay in the database). The sections use `@host/renderer/connectionDialog`, `query`
  (`connectionsTunnelledThrough`), `workspaceScope` and `files`; a kind's own prompt in the dialog is `ctx.askInDialog`.
- The assistant is offered the items as `AIAppContext.remotes` (`kind`, id, name, tag, and `readOnly` for a kind that has the
  switch). An action handler (`open_ssh`) is registered with `ctx.aiActions.register` after the kind; its `run` imports its module
  so `activate` stays loadable in plain Node, and checks that the id is in the selected workspace.
- Tests: the setup file registers each kind's core (`extension-registry/testing/registerKindCores.ts`); a test of a surface that
  lists kinds calls `registerKindRendererPacks()` (`@ext/registry/testing/kindRendererPacks`) after its mocks, or activates
  `RENDERER_EXTENSIONS`.

## IPC

- Channels and events are declared in the extension's `shared/ipc.ts` by declaration merging into `IpcChannels` /
  `IpcEvents`, each under a prefix the manifest lists in `ipc.prefixes`. A prefix ends in `:` and may not overlap a core prefix
  (read from the core contract by `extension-registry/coreIpcPrefixes.ts`) or another extension's; `registry.test.ts` checks it, and `ctx.ipc.handle` throws at registration on a
  channel outside the extension's own prefixes.
- Register handlers in `activate` with `ctx.ipc.handle` / `ctx.ipc.trustedHandle`; call them from the renderer with
  `extensionInvoke` / `onExtensionEvent` (`@host/renderer/ipc`). Preload is not edited.
- An event that carries `MessagePort`s is listed in `ipc.portEvents`; preload re-posts it into the page, and the renderer
  listens with `onExtensionPort`.
- Main reads a package's `ipc` and `workers` from its signed manifest and hands preload the prefixes at window creation;
  there is no static list (every extension is a package since P3; the built-in path went in P4).

## Registration

- **Every extension is a package** (SQLite included, as a built-in package). `npm run ext:build` (part of `npm run build`
  and `npm run dev`) signs them into `out-ext/` and extracts them to `out-ext/bundled/` (shipped as `resources/extensions`);
  main verifies and loads them at boot (`electron/extension-host/packages/`). Their source is listed only in
  `rendererPackaged.ts` and `dialectsWorkerPackaged.ts`, which the dev server and tests import and a production build never
  does. Renderer tests activate `RENDERER_EXTENSIONS` from `@ext/registry/rendererPackaged`.
- A packaged extension's code reaches the host only through the host module tables (`shared/extension-api/hostModules.ts`);
  an import the table lacks fails `npm run ext:build`. Its utility processes start through `ctx.workers.fork(name)`, which
  forks the host bootstrap `ext-utility-host.js`; never `utilityProcess.fork` a package file.
- **Dialect packs** (K5) are ordinary extensions: `main/index.ts` exports a `MainExtension` whose `activate` calls
  `ctx.dialects.register({ core, main })`, `renderer/index.ts` a `RendererExtension` registering its `DialectRendererPack`
  (`ui.ts`, `editor.ts`, `results.ts`, `connection.ts`, `icon.tsx`, `telemetry.ts`), and `worker/index.ts` exports
  `createAdapter` and its `core` (the DB worker registers it). A pack is bound to its package when its main half registers, and main sends
  its verified `worker/index.mjs` with each connect request. `extension-registry/dialects.ts` (`DIALECT_CORES`) is for tests only.
- Contribution-point registries accept registrations at any time and every `register` returns a `Disposable` (the extension's
  `ExtensionScope` disposes them together). A duplicate id throws, so renderer dev HMR of a module that registers needs a page
  reload. Components that render a registry subscribe with `useRegistryList(registry)`; ones that read it through helpers call
  `useExtensionActivationVersion()`. A launcher kind's hooks are called per component instance from a snapshot of the kinds
  (`src/launcher/launcherKinds.ts`); `LauncherKindsBoundary` remounts the launcher when that list changes. A new
  contribution point is added only in the phase that first uses it — never ahead of its first caller.

## Defining an extension

Each process entry is one typed definition for the kind of extension it is, from that process's own front door (a bundle
imports only its half, so there is no single object spanning the three). The host does the registration and its order.

| Process (entry)              | Helper                                              | Kinds (`kind`)                                                              |
| ---------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------- |
| `main/index.ts`              | `defineMainExtension` (`@host/main/define`)         | `dialect` (core + `DialectMain`), `connection-kind`, `feature`              |
| `renderer/index.ts(x)`       | `defineRendererExtension` (`@host/renderer/define`) | `dialect` (core + every renderer half), `connection-kind` (pack), `feature` |
| `worker/index.ts` (dialects) | `defineWorkerExtension` (`@host/worker/define`)     | `dialect` (core + `createAdapter`, optional `ops` and `isReadOnly`)         |

- A dialect: `export const x = defineMainExtension({ kind: 'dialect', core, main })`, the renderer likewise with `ui`, `editor`,
  `results`, `connection`, `icon` and `telemetry` (all required), and the worker
  `export const { core, createAdapter } = defineWorkerExtension({ kind: 'dialect', core, createAdapter })` (the worker loader
  reads those names, and `ops`). The returned main and renderer entries carry `pack`, the registered pack, for the test registries.
- **Dialect ops**: what a dialect needs beyond `DatabaseAdapter` (Redis's SCAN pages, typed
  reads) is an op, never a new adapter method. Declare it by merging into `DialectOps` (`declare module '@host/shared/dialects/ops'`,
  in the pack's `shared/`, named `<pack>.<op>`), run it in the worker entry's `ops` (`{ writes, run(adapter, req, { signal }) }`;
  the worker refuses a `writes` op when the pack's `isReadOnly(config)` says so, and a cancelled op rejects with `ECANCEL`), and
  call it from the main half's `activate` handlers with `ctx.dialects.callOp(connectionId, op, req, { signal })`, after validating
  the request. `callOp` refuses a connection of a dialect the calling package did not register (one package per dialect), and
  one that is not open. The DB worker accepts an entry's `ops` only as a table of `{ writes, run }` and `isReadOnly` only as a
  function.
- **Dialect streams** (D3): long-lived worker → window streams are declared by merging into `DialectStreams`
  (`@host/shared/dialects/ops`) and implemented in the worker entry's `streams` (`{ open(adapter, req, sink, ctx) }` returning a
  cleanup function). Main opens one with `ctx.dialects.openStream(connectionId, op, req, { owner, portEvent, requestId, signal })`
  (checking dialect ownership and `manifest.ipc.portEvents`), transfers one end of a `MessageChannelMain` to the worker
  (`dialect-stream-open`), and posts the other to the window. The worker batches items (75 ms / 500 items / 256 KiB) and pauses
  after 4 unacked batches with a bounded drop-oldest buffer (5 000 items / 4 MiB); every close path (port close, window destroy/navigate,
  disconnect, worker exit, pack deactivation, source error) runs cleanup once and empties both registries.
- A connection kind: the helper registers its core (main) or pack (renderer) **first**, then runs your `activate`.
- A feature: `shared` (the `ExtensionSharedContribution`) is registered before your `activate`.
- `extension-registry/entries.ts` meets the three processes by type: add the extension's line to `ExtensionEntries` with the
  shape of its kind (`DialectEntry`, `KindEntry`, `FeatureEntry`); a missing or wrong entry fails `npm run typecheck`
  (`*.typecheck.test.ts` fixtures prove it with `@ts-expect-error`).
- A plain `MainExtension` / `RendererExtension` object still loads: the helpers only build one.

## Install and uninstall without a restart

- An install, update or uninstall applies while the app runs unless `liveApplyProblem`
  (`electron/extension-host/packages/liveApply.ts`) says otherwise: an uninstall that another package depends on or of a
  package the app also ships, and an update or uninstall of one with native files on Windows. Those queue for the next start
  with the reason in `PendingExtensionChange.reason`. A change that fails to apply live falls back the same way.
- Local tables are created (idempotent DDL) when the package is added and stay, with their ownership record, when it goes;
  "remove its data" is the user's separate choice. A dialect's adapter registers when its pack does and unregisters with it,
  its owner is recorded after activation, and the job worker (which keeps loaded dialect code) is recycled when a dialect
  package is turned off or removed (`JobHost.recycle()`: now when idle; a busy worker is retired, finishes its jobs and is then killed, and the next job forks a fresh one).
- A window's extension IPC lists (prefixes, port events) start from `additionalArguments` and are then replaced whole by
  `extensions:ipc-lists-changed` (preload-only, not in `IpcEvents`, versioned; preload also pulls the current ones at load).
  Main sends it only after it verified (`loadInstalledPackage` also refuses core or other packages' prefixes) and activated
  the package, and before the window deactivates one; a package still starting is withheld (`withholdIpcLists`). Preload drops
  `ext.on` subscriptions and port relays of a lost prefix. Only `electron/preloadIpcLists.ts` holds the lists.
- `ExtensionLive` (`electron/services/extensionLive.ts`) does it: activate = main, then the window (`extensions:live`
  `activate`); remove = the window first, then main. The window answers `extensions:live-done`; both are core channels, main
  to window and window to main, trusted senders only.

## Turning an extension off

- The user's "Disable" is `disabled.json` (ids, `ExtensionStore.setDisabled`), apart from `installed.json`'s `enabled`, which says
  which installed version loads. A disabled package stays loaded and listed (its manifest, tables, labels and preload IPC
  prefixes stay), is never activated, and shows `disabled: true` in `extensions:list`. Its IPC prefixes remain in preload's
  allow-list but have no handlers, so a call fails; that is fine.
- `extensions:set-enabled` persists first, then applies live through `ExtensionLive.disable` / `enable` (every loaded package can,
  no classifier); a failure queues a `disable` / `enable` pending change with the reason. A disable that another running
  extension depends on is refused.

## Crash containment

Extensions are first-party and run in-process with no sandbox; the host only keeps one that breaks from taking the app down.

- A main `activate` that throws, or a renderer `activate` that throws, turns the extension off for the session
  (`electron/extension-host/crashes.ts`); the renderer half of one whose main half crashed is not activated. What it registered
  before the throw stays until B4. The user sees a notice (`ExtensionCrashNotices`, `extensions:crashed` / `extensions:crashes`).
- Every `ctx.ipc` handler runs in `guardExtensionCall`. **Report an expected failure by throwing an `Error`** (or one with a
  `code`/`cause`): only a built-in bug type (`TypeError`, `ReferenceError`, `RangeError`…) with neither counts as a crash, and a
  crash makes every handler of the extension refuse until a restart.
- Tabs, app windows, app effects and launcher apps render inside `ExtensionViewBoundary` (or an empty boundary for effects):
  a render throw shows "stopped working" with a reload button.
- `userData/extensions/boot-crashes.json` (`packages/bootCrashes.ts`) counts starts whose activation did not finish (main counts
  before it calls `activate`, so a hard crash counts too) or whose renderer activation threw. At `BOOT_CRASH_LIMIT` (3) in a row the
  extension does not load until the user picks "Turn on" (`extensions:turn-on`, applies at the next start).

## Import rules (ESLint-enforced)

- **One front door.** Extensions import the host only through `@host/*`, plus `@shared/utils/*`,
  `@shared/types/*` and their own `@ext/<id>/*`. `@renderer/*` and `@electron/*` are forbidden in every half, tests included;
  the imports that predate the rule are recorded in `eslint-suppressions.json` and only go down. What extensions share is
  re-exported there: `@host/renderer/ui` (the primitives), `icons`, `log`, `terminal`, `settings` (with `matchesShortcut`),
  `sqlEditor` (async: `import()` it), `dialects` (query-mode types), `sqlCompletion` / `sqlKeywords` (column docs, snippets);
  `@host/shared/sql` (the SQL helpers, every process); `@host/main/keyPath` and `@host/main/log` (both also in the worker
  table, for utility-process code in a `main/` half); `@host/main/testing/adapters` (a fake adapter for tests). Need something
  else? Re-export it from the matching `@host/*` module, add it to the host module tables, bump `HOST_API_VERSION` and run
  `npm run ext:api-baseline`; `ext:api-check` hashes the types of every symbol the surface re-exports, not just the
  `export … from` line. Keep the old `@renderer/*` / `@electron/*` table ids: packages already published still load them.
  `extension-registry/` is host assembly, not an extension, and is outside the rule.
- Tests come in two tiers (Vitest projects in `vitest.config.ts`). A plain `*.test.ts(x)` runs in `ext-standalone`, which
  resolves only extension code, `@shared/*` and `@host/shared/*` (and `@core/*` only from those two), with no setup file:
  it is what darang-extension's own CI runs. A test that needs anything else (`@host/renderer|main|worker/*`, `@renderer/*`,
  `@ext/registry/*`, the registered packs) is named `*.host.test.ts(x)` and runs in `ext-host`, in the host's CI only.
  A new test is standalone unless it cannot be. The SDK's test kit gives standalone tests the `define*Extension` helpers
  (`@host/{main,renderer,worker}/define`) and `@host/main/testing/{dialectOps,adapters}` (`TESTKIT_MODULES` in
  `scripts/sdk/export.mjs`); `activateForTest`, the AI harness, crypto and table helpers drive host code, so tests that use
  them stay `*.host.test.ts`.
  A standalone test also reads no file outside its extension (the host's `src/styles/tokens.css`, `docs/`): resolve
  paths from `__dirname`. `npm run ext:gate` rehearses darang-extension in an empty folder (SDK only: type check, lint
  with the extension repo's rules, standalone tests, test-key build of every package); CI runs it.
- Extension source (not its tests) has no `@renderer/*`, `@electron/*` or `@core/*` import at all, static or `import()`:
  ESLint's `no-restricted-syntax` block fails on one, with no suppressions, since a package and the public repo see only `@host/*`.
- Never another extension (`@ext/<other>/*`), except the folders in `scripts/extensions/sharedSources.mjs` (the SQLite
  family), which the importing package bundles at build time.
- `extensions/*/shared/` stays process-neutral; `extensions/*/renderer/` never imports `electron`,
  `node:*`, or `@electron/*`.
- Host code (`src/`, `electron/`, `shared/`, `core/`) imports extensions only through `@ext/registry/*`, static or `import()`,
  tests included. A host test that needs an extension's module (a store, a dialect adapter for a live-database test) imports
  it from `@ext/registry/testing/internals/<id>/<path>`, a one-line `export *` of that module, so the host's reach into
  extension code stays listed in one folder. `vi.mock('@ext/<id>/…')` names a module to replace, not an import, and stays.

## Tooling rules

- **Dependencies:** `extensions/` is an npm workspace (`extensions/package.json`, `darang-extensions`). A package only
  extensions import goes in its `devDependencies` (the build bundles it, or stages a native one); the host's own
  `package.json` never lists it. `react`, `react-dom`, `zustand` and `echarts` are `peerDependencies`: the host serves them
  (host module table) and Vite dedupes them. Run `npm install` from the repo root, never inside `extensions/`.
- **Moving files into an extension:** rename keys in `eslint-suppressions.json` in the same commit
  with `node scripts/moveSuppressions.mjs <from> <to>` so lint debt counts stay unchanged; never run
  `npm run lint:prune` to drop old keys.
- **Footprint baseline:** `extension-registry/footprint.baseline.json` caps host references per
  extension id (`npm run ext:footprint`); the baseline only goes down, aiming for 0. A line where the word names something
  else (the OpenSSH program in the shell policy) carries `// footprint-ignore: <reason>` and is not counted.
- **Non-database connection kinds:** a kind's rows are declared in its manifest's `connectionKinds` (`id`,
  `listedByLegacyServers` for a kind servers knew before the `x-darang-included` header, and `tunnelConfigKey` for a kind that is a
  tunnel source, so the dialog can name it while it is not installed); `connection:list` and sync read them from there.
- **Non-database connection kinds (server note):** `darang-server` hard-codes
  `NON_DATABASE_DIALECTS` (`['ssh', 'kubernetes']`). A _new_ non-database connection kind requires
  a `darang-server` update deployed before the client change.
