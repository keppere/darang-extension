# extensions/kubernetes/renderer/ — renderer Kubernetes rules

(`KubeClusterConfig`), not a `DbDialect`. It opens into its own workspace section in the navigator
sidebar, with tabs for resources, overview, kind lists and individual objects.

## Security and credentials

- **The renderer never sees a kubeconfig.** `kubeApi.importPreview` returns `KubeContextInfo`
  metadata; the parsed document waits in the main process (`importSessions.ts`), and `kubeApi.list`
  returns `KubeClusterConfig` derived by `toClusterConfig`. Credentials stay in the main process and
  worker. Test new renderer fields against `JSON.stringify(...)` containing no token or key material.

## Pure builders and tests

- **Tree, list and overview builders are pure and tested.** `buildKubeRows` (`kubeTree.tsx`, tested in
  `kubeTree.test.tsx`), `fromTable` / `appendPage` / `applyWatchEvents` (`listRows.ts`, tested in
  `listRows.test.ts`), `summarizeCluster` (`overview.ts`, tested in `overview.test.ts`), and
  `summarizeObject` (`objectSummary.ts`, tested in `objectSummary.host.test.ts`) have no side effects,
  no IPC calls and no store reads. Keep data-fetching effects and store hooks in components and hooks
  so the builders stay unit-testable.

## Action menus and row handlers

- **One definition of an object's menu.** `kubeObjectMenu` (`objectMenu.ts`) defines the actions for an
  object across the tree, list tabs and search. Every surface offers the same actions in the same order.
- **One definition of launcher row handlers.** `useKubeRowHandlers` (`useKubeRowHandlers.tsx`) defines
  `activate`, `actions`, `onArrow`, `primaryLabel` and `renderDetail` for rows of a cluster's tree and its
  search hits across the Schema app and the Explorer.
- **Overview and Applications page rows.** `Overview` and `Applications` sit at the top of the Resources tree
  (depth 0, not expandable, icons `Gauge`/`Layers`); their activation, leaf arrow behaviour and detail pane
  are handled in `useKubeRowHandlers`.
- **Keys of rows must be prefixed when embedded in another tree.** `useKubeTreeRows` accepts
  `keyPrefix` and `depthOffset`. When embedded in the Explorer (`useExplorerModel.tsx`), row keys are
  prefixed (e.g. `kube:${clusterId}/`) so their keys do not collide with database or other cluster
  rows, and are indented under their cluster folder.

## Stores and lifecycle

- **Stores forget results for clusters closed or removed.** `useKubeStore.getState().remove(id)` cleans
  connections, resources and scope entries, and calls `forgetConnection`. `closeKubeCluster`
  (`closeKubeCluster.ts`) disconnects the worker, drops its tabs through `@host/renderer/tabs`, and calls
  `useKubeTreeStore.getState().forget(clusterId)` and `useMetricsHistoryStore.getState().forget(clusterId)`. Async reads must check whether the cluster was closed
  or removed before writing back to the store.
- **Sticky Resources tab is never persisted.** `ensureKubeResourcesTab` (`kubeTabs.ts`) opens the cluster's navigation
  tab, the `kube-resources` kind, which is `sticky`: first in its section, never closed by the user, never saved. It is
  re-created on open (and by the sidebar for a cluster restored without it) and dropped only when the cluster closes.

## Search and the index

- **Search uses the local index, not `schema_index`.** `useKubeSearch` queries `kube_index` via
  `kubeApi.indexSearch` (`KubeIndexRepository`). Cluster search is kept apart from `schema_index` because
  Kubernetes kinds are open-ended (including CRDs) rather than navigator `EntityKind` values, and
  objects belong to cluster namespaces rather than database schemas. Secret names and values are never
  indexed.

## V2 (issue #273)

- **Cluster tools are one tab kind**: `kube-tool` with `tool` (`rbac`, `forwards`, `helm`, `create`, `kubectl`,
  `multi-list`, `compare`, `merged-logs`, `applications`, `application`, `terminal`) and `args`. Open them through `openKubeTool.ts`,
  which is also where a tool's one-tab-per-key rule lives. A new tool is an entry in `KubeToolId`, `KubeToolTab`'s table and
  `TOOL_ICON` in `index.ts`. The kubectl and terminal tools are never persisted (a restart must not run a command), and the live
  tools are pinned (`SESSION_TOOLS`, `LIVE_TOOLS`).
- **One menu per object and per kind** (`kubeObjectMenu`, `kubeKindMenu`): add actions there, not in a surface.
  `useKubeRowHandlers` takes a cluster id or a function of the row, so the Explorer's several open clusters share it;
  its rows are prefixed `kube:<id>/` (`useKubeTreeSet`).
- **Pure builders stay pure and tested**: `withMetrics`/`MetricsHistory` (`metrics.ts`), `mergeLists` (`multiList.ts`),
  `normalizeForCompare` (`compare.ts`), `parseForwardPairs`, the CRD form helpers (`crd/form.ts`, which edit the YAML
  document and keep comments) and `crd/registry.ts` (forms are data: add a resource by adding an entry, whose quick
  actions may only patch labels, annotations and spec).
- **Metrics are polled in the renderer** (`useKubeMetrics` reads `metricsHistory.store`: one poller per cluster, 15 s, paused while the window is hidden, stops when the
  cluster has no metrics-server) and the history is bounded (480 readings per series; an object missing from two polls of its own scope is dropped).
- **Prometheus metrics data and series** (`useKubeMetricsData`, `promSeries.ts`): `useKubeMetricsData` chooses the source (`prometheus`, `metrics-server`, `none`), handles `auto` fall-back with 5-minute negative cache, polls Prometheus pausing while hidden, and `promSeries` transforms raw SI results into chart series and mark lines.
- **Changes that need a typed name** (`setSecretKey`, `deleteSecretKey`, `rollbackRelease`) go through `typeName`; the
  name travels as `confirmName` and main checks it again.

## Columns and overviews per kind

- **`columnsFor(group, resource)` and `overviewFor(group, kind)`** (`extensions/kubernetes/renderer/columns/`, `extensions/kubernetes/renderer/overview/`) are the registries of
  each kind's list columns and overview values, one entry per kind, pure functions of the object. `toGrid` takes the specs and the
  list's objects; a kind without a spec, or a list that came back without objects, falls back to the server's columns (all of them).
  Both folders have a `types.ts` that is the contract: change it with a plan, not from a group file.
- **`extensions/kubernetes/renderer/overview.ts` (the cluster summary) and `extensions/kubernetes/renderer/overview/` (per-kind specs) share a name**: import the registry as
  `./overview/index` (a bare `./overview` resolves to `overview.ts`).
- **`ListData.objects` stays index-aligned with `rows` and `refs`** through `fromTable`, `appendPage` and `applyWatchEvents`.
- **Status colours are words, in one place** (`statusTone.ts`): add a status there with a test, never a colour in a column spec. A link target
  (`KubeColumnSpec.link`) names a kind and a name; `openKubeLink` finds the kind in the cluster's discovered resources.

## Editing the Overview

- **What can be edited is data on the spec**: a row, a table, a section carries `edit` / `table.edit` / `table.cellEdits` / `mapEdit`
  (`overview/types.ts`, built with `overview/editHelpers.ts`). A property that cannot change on an existing object gets `editLocked` with the
  reason; a derived value gets nothing. The path is the manifest path, a container is addressed by NAME (`byKey`), and the input starts from the
  value read at the path, never from the display text. A section never has both rows and a table with the same content (the page draws both).
  A section with mapEdit is the key/value block itself and has a title; while editing is on, the editable grid replaces its rows AND
  its table; a table (or rows) on it is the read-only view for when editing is off. The first section of a kind never has mapEdit.
- **Edits are a draft over the shown YAML** (`editing/`): `setEntry` / `applyDraft` (keeps comments, resolves `{key,value}` steps against the
  current document, reports `stale`) / `detectConflicts`. Nothing reaches the cluster before the review. A Secret is refused by the model
  too. A table edit writes the **whole list** (`{ type: 'list' }`), a key/value block the whole map, so no address is moved by an earlier change.
- Root sections (`spec`, `metadata`…) are never pruned when their last field is removed.
- **The YAML text is another way to make the same draft**: `draftFromYaml(liveYaml, text)` diffs the typed manifest against the live one into
  entries (`keepBases` keeps the conflict bases of edits that were already there). `applyDraft(draftFromYaml(a, b))` parses equal to `b`; keep that
  true. Grid rows come from `gridModel.ts` (`listModel` / `mapModel` and their operations), pure and tested: a row is kept, new or deleted, and a
  new item is told from an edited one by sharing a field with the live item (`matchOrigins`), never by position alone.
