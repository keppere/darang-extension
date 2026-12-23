# extensions/kubernetes/renderer/components/ — Kubernetes tab rules

(`KubeResourcesTab`), cluster health (`KubeOverviewTab`), resource lists (`KubeListTab`), and single
objects (`KubeObjectTab`).

## Lists and grids

- **Icons for kinds and lists:** a kind has its own icon, a list uses `ListTree`.
- **Read-only grid for lists.** `KubeListTab` renders resource tables via `AbcGrid` with empty pending
  mutations (`pendingEdits={NO_PENDING}`, `pendingDeletes={NO_PENDING}`, `pendingInserts={NO_PENDING}`) and
  `editabilityContext={null}`. A kind benPocket has a table for (`columnsFor` in `extensions/kubernetes/renderer/columns/`) is built from each
  row's whole object, with benPocket's headers in benPocket's order (one deliberate exception: on Pods, Status sits right after Name so it is in view
  in a window of any width; do not move it back); any other kind (custom resources) uses the server's
  Table columns. **Every column is shown at the start**; the column menu still lets a person hide one. Local sort,
  text filter and column toggle stay.
- **`KubeGrid.crud` turns the grid into an editor, on `AbcGrid`'s own CRUD**: `KubeGrid` only speaks the protocol (a pseudo table `items`, a hidden
  primary key column `__row` that carries each row's id, `changed` cells as pending edits, `deleted` rows as pending deletes, `onCellEdit`,
  `onRowMenu`, `onSelectedRows`). What a change means is the caller's: `EditableGrid` adds the toolbar, menu, Delete key and `parseInput`
  validation, and `EditableTable` / `EditableMap` give it the rows of `listModel` / `mapModel` (`extensions/kubernetes/renderer/editing/gridModel.ts`). A new row is
  an ordinary row marked changed, and a removed one stays in place, struck through, until Restore or Apply.
- **`KubeGrid` for object-page tables.** Detail tables (overview spec tables, Conditions, Events, related Pods and Endpoints) render via `KubeGrid` (wrapping an embedded `AbcGrid`). Link clicks route through `openKubeLink`, status cells use `kubeStatusTone`, local sort runs via `displayOrder`, and empty lists render `emptyText` in a padded block.
- **Cluster overview sections.** `KubeOverviewTab` renders cluster health from pure `summarizeCluster` (gauges, summary cards, history, top consumers, nodes, attention and warnings) using small components in `overview/`. Refresh keeps existing state until the new read lands.
- **The Resources tree follows benPocket's sidebar** (`buildKubeRows`, `extensions/kubernetes/shared/kubeResources.ts`): Cluster Overview, Applications, Nodes, the folders Workloads, Config, Network (with Port Forwarding), Storage, then Namespaces, Events, Helm, Access Control, Custom Resources (the CRDs first) and Other (what the API serves that benPocket does not list). A kind's place and order are `PLACEMENT`; its name in the tree is `kubeTreeLabel` (`Daemon Sets`, `Config Maps`). Workloads is open on a cluster's first visit, so an e2e spec opens a folder with `openKubeGroup` (`e2e/helpers/kubeTree.ts`), never a bare click that would close it. The Applications row opens onto the applications (`loadApplications` in `kubeTree.store.ts` reads the three workload kinds and groups them; a click opens the row, Enter or a double click opens the Applications tab, and an application row opens its page). A kind still opens onto its objects, with the detail pane beside the tree, which benPocket does not have.

- **The status bar has a cluster mode** (`KubeStatusBar`, every kind's `statusBar`): one version badge
  (`StatusVersionBadge`, shared with the database and SSH bars) and nothing else. A dot in the state's colour marks a cluster that is not
  healthy, and the state's words stand in for a version not yet learned. Its hover popup lists the state, the cluster, namespace, mode,
  environment, what it serves, and what the active tab fills: a tab says what it has to say through `kubeTabStatus.store.ts` (`publish` on
  change, `clear` on unmount): the list tab publishes its row count and whether its watch is live, which is why the list header carries no
  Live badge. The object tab likewise publishes its watch follow state (`live`, `reconnecting`, `deleted`), so its header carries no Live
  badge. Another kind of tab joins by adding a shape to `KubeTabStatus` and a row in `KubeStatusBar`. The database stats and Console button
  never show on a cluster tab.

## Secrets and sensitive data

- **Secret values are masked in the worker and revealed one key at a time.** The worker redacts Secret
  `data` and `stringData` before sending JSON or YAML to the renderer (`toDisplayObject` in
  `extensions/kubernetes/main/client/redact.ts`). `KubeObjectTab` displays secret keys in its overview; a key's value is
  fetched only when the user explicitly clicks "Reveal", via `kubeApi.revealSecret`. Never expose a bulk
  reveal action.

## Async effects and staleness

- **Effects that load must ignore stale results.** Hooks and tab effects fetch asynchronously; a cluster
  switch, namespace change, tab unmount or Refresh can cause earlier in-flight requests to complete out of
  order. Protect every async read with a cancellation flag (`let current = true; ... return () => { current = false; }`)
  or a monotonic request counter ref (`latest.current++`). This also guarantees clean behaviour under React
  StrictMode double-mounts.

## UI primitives and styling

- **No raw HTML elements where a primitive exists.** Use primitives from `src/components/ui/` (`Button`,
  `Input`, `Select`, `ContextMenu`, etc.) instead of `<button>`, `<input>`, or `<select>`.
- Colours and spacing follow `src/CLAUDE.md`: Tier 2 semantic tokens only (`bg-bg-base`, `border-border`,
  `text-text-primary`, `text-text-muted`), never raw hex or rgb values.

## Tab kinds

- **The seven tabs are the extension's tab kinds** (`kube-resources`, `kube-overview`, `kube-list`, `kube-object`, `kube-logs`,
  `kube-shell`, `kube-tool`; payloads in `../kubeTabModel.ts`, registered in `../index.ts`). A view gets a `KubeTab` (the payload
  under the names the views were written with: `kubeClusterId`, `kubeObject`, `kubeToolArgs`…) and `isActive`, and changes its tab
  only through `../kubeTabs.ts` (`setKubeView`, `setKubeContainer`, `updateKubeToolArgs`) or `@host/renderer/tabs`, never the tabs
  store. `migrateV1` claims tabs saved with the old `isKube*Tab` flags; a new kind needs a migration only if an old flag saved it.

## V2 (issue #273)

- **Secret values still never leave in bulk.** `KubeObjectTab` can change or remove one key of a Secret; "Edit…" reveals that
  one key into the editor on purpose. Never add a "reveal all" or an editor for the whole Secret.
- **YAML editors go through `YamlBox` / `YamlDiff`** (the host's Monaco editor, an async host module loaded on first use); the Create, Helm and Compare tabs
  use them, and so does the object page: `KubeYamlView` is `YamlBox` over the page's draft, and `KubeApplyReview` (on `YamlDiff`) is the one
  review of a change (the CR form writes its manifest into the draft and opens it).
- **The Helm tab never shows a release Secret**, only the decoded fields; its values are shown unmasked on purpose (they are
  the user's own, as `helm get values` prints them).
- **Live tool tabs are pinned** (`pinned` on `kube-tool`, `LIVE_TOOLS`): a forward, a running kubectl command, a following
  merged log or a terminal must not be remounted away.
- **The object YAML tab must be checked on screen, not only through `window.e2eKubeYaml`**: the view is `flex-1`, so its
  wrapper has to be a flex column or it collapses to 5 px while the hook still returns the text (UAT U-19).
- **Applications list and page** (`KubeApplicationsTab`, `KubeApplicationTab`): workloads are grouped into applications by `app.kubernetes.io/*` labels and the Helm annotation. The list shows `Instance · Application · Namespace · Managed By · Version · Workloads · Ready · Age · Status`, with `Instance` linking to the application page. An application page shows its properties, Workloads table, and related namespaced resources matching its `labelSelector` (Pods, Services, Ingresses, ConfigMaps, Secrets with names/types only, ServiceAccounts; empty lists omitted).

## benPocket parity and live pages

- **Columns and overviews are data, per kind** (`extensions/kubernetes/renderer/columns/<group>.ts`, `extensions/kubernetes/renderer/overview/<group>.ts`, contracts in the
  `types.ts` beside them): the reference is `../benpocket/src/renderer/tools/kuberneter/` (`<Kind>Table.tsx`, `<Kind>Detail.tsx`, the
  transformers). A new kind is an entry in the group file plus a test that asserts the header list and order, never a branch in the grid
  or the tab. An empty text cell prints `—` and a missing CPU or memory reading `N/A`, as benPocket does.
- **An object page watches its own object** (`useKubeObjectWatch`): the Overview, YAML and Events views read the hook's object. The watch has
  **no `resourceVersion`**: an object's own version can be older than what the cluster keeps (k3s compacts quickly) and a watch started
  from it ends with 410 at once; without one the server replays the object, then follows it. A draft in the YAML editor is never overwritten
  by a live update.
- **A page that comes back from cold paints at once** (`extensions/kubernetes/renderer/objectViewCache.ts`): only the most recent tabs stay mounted (`useHotTabs`; Settings → General → Tabs kept open, default 8), so an
  object page that was unmounted is built again. `useKubeObjectWatch` starts from the last object it had for that cluster and object (bounded, forgotten
  with a deleted object or a closed cluster) with `loading` set, and the fresh read replaces it behind it; `KubeObjectTab` does the same for the events,
  restores each view's scroll (saved only once the position was put back: the browser clamps it while the content is short) and `KubeOverviewSections`
  the folded groups. Editing waits while `loading` (the object on screen may be stale). The view state is dropped when the tab is really closed, the objects
  when the cluster is. A new tab kind that remounts should do the same rather than start empty.
- **Related lists on an object page** (a Deployment's Revisions and Pods, a Node's pods, a CronJob's jobs, a Service's endpoints) are driven by a pure registry (`relatedListsFor` in `extensions/kubernetes/renderer/relatedLists.ts`), rendered with `KubeGrid`, and kept live with `useKubeList` server-side filtered by selectors (`KubeRelatedLists.tsx`).
- **The clock is state, not `Date.now()` in render**: an overview or list that shows an age re-renders on a 30 s tick (`react-hooks/purity`).
- **Time display:** an instant from the API is shown through `kubeTime`, in the user's zone.
- **The object page has two tabs, Overview and YAML (and Settings for a custom resource with a form).** Events end the Overview; a menu's
  "Events" (`openKubeObject(..., 'events')`) opens the Overview scrolled to them. The tab bar has a fixed height (`h-9`).
- **The object's actions are icon buttons in a single bar and canonical order** (`ObjectActionBar.tsx`, `availableActions` in `objectActions.ts`):
  the order is `OBJECT_ACTION_ORDER` across every kind, slots that do not apply are omitted, the name is the tooltip and the `aria-label` (e2e finds them
  by that name), and the reason a button waits ("This cluster is read-only", Secret edit note) goes in the tooltip. A disabled button gets no pointer events, so the
  tooltip's trigger is the span around it, focusable via tabIndex while disabled.
- **List columns have kinds** (`KubeColumnSpec.type`: `age`, `status`; `KubeColumnSpec.link`): `toGrid` turns them into `FieldInfo.cellKind` and
  `GridData.links`, and `KubeListTab` opens a link through `openKubeLink` (the same function the object page's related links use). A column headed
  Namespace is always a link to the Namespace, and one headed Name a link to the row's own object (a custom resource's too). An age stays an ISO timestamp in the row: the grid counts it, so a rebuilt row is never stale.
- **A list's selection survives its updates**: `KubeListTab` passes `rowKey={gridRowKey}` (the object's uid, carried on the row object but
  not as a cell). Never copy a row (`{...row}`) between `toGrid` and the grid: the key lives on the object.

## Chart kit (M1)

- **Charts use the chart kit (`extensions/kubernetes/renderer/components/charts/`).** Never import `echarts` directly; use `<KubeChart>` (it loads the host's `echarts` on the first chart), `<LineChart>`, `<StackedAreaChart>`, `<ConcentricGauge>`, or `<Donut>`. Option builders return plain objects with CSS variable tokens; colours are resolved dynamically on theme change.

## Metrics source

- **The panel reads from the source the cluster chose** (`useKubeMetricsConfig`: auto, Prometheus, metrics-server, none). Prometheus numbers come from `useKubeMetricsData` (worker: `extensions/kubernetes/main/client/prometheus.ts`, through the API server's service proxy); metrics-server numbers from `metricsHistory.store` as before. `KubeMetricsPanel` takes an `object` or an explicit `target` (a list of pods: the Application page). Network and Filesystem exist only with Prometheus; the panel clamps its tab and range when the source changes. The settings are per cluster on this device, never synced, and live in the Settings window (section Kubernetes → Metrics, `KubeMetricsPage` over `KubeMetricsSettingsForm`): the panel's gear and the Overview's menu call `useUIStore.openSettings('kube-metrics', { kubeClusterId })`, never a dialog of their own.
- **Never ask a Prometheus that is not there on every tick**, and never remember "no data for this pod" as "no Prometheus" (`useKubeMetricsData`).
  Whether the cluster has a Prometheus is detected on its own (`detecting` / `autoPromAvailable` / `detectedSource`, remembered 5 minutes), with or without a target: the footer says "No Prometheus found" only after detection said so, "Looking for Prometheus…" before, and an object with no pods (a Service whose selector matches none) shows the detected source and "nothing to chart".

## Metrics panel (M2)

- **Metrics panel (`extensions/kubernetes/renderer/components/metrics/KubeMetricsPanel.tsx`).** Mounted in `KubeOverviewSections`. Shows CPU and memory charts for kinds with metrics (Pod, Node, workloads, Namespace, Service, Ingress); returns null for other kinds. Uses real readings only from `metricsHistory.store.ts` (via `useMetricsSeries`); never invents points. Range control clamped to collected data.

## Editable Overview and YAML

- **One draft for every view.** The page owns the draft (`edit/useOverviewDraft`, provided to the controls through `OverviewEditContext`); the
  Overview's controls and the YAML view both write to it, so an edit in either shows in the other. The controls (`EditableCell`,
  `EditableMap`, `EditableTable`, all on `EditInput` or `EditableGrid`) know only the controller, never the tab, the store or the cluster. A
  control without a controller, with `enabled: false` or a `lockedReason` is the plain text with the reason as its tooltip. Editing is off for a
  read-only cluster, a change under way, a deleted object, a Secret and an Event (the YAML view is then read-only, with the reason above it).
- **The YAML tab is an editor from the start** (`KubeYamlView`): typing is read as edits (`draftFromYaml`: maps to their leaves, a list or a
  scalar whole), never sent. The typed text is kept in `kubeEditDraft.store` (`yaml`) and restored exactly while it still means the draft;
  otherwise it is rebuilt from the draft over the live manifest, so a live update never overwrites typing. YAML that does not parse keeps its
  text, shows the reason in the bar, cannot be applied and counts as unsaved (`unsavedKubeEdits`). The "Edit YAML" action just opens the tab.
- **One bar, one review.** `EditBar` (Discard, Apply…) sits over every view and shows only when there are edits; Apply… opens
  `KubeApplyReview` (dry run, diff, confirm, apply) in a `Dialog`. When the cluster changed a value after editing began, Apply overwrites the cluster's value (last writer wins), and the review warns with "Overwrite and apply". The review's confirmation opens over it, so a test clicks the LAST
  `.dialog-overlay`'s Apply.
- **The draft lives in `kubeEditDraft.store`, by tab id**, not in the page: a tab that goes cold unmounts its page and the edits must be there
  when it comes back. `guardUnsavedRowChanges` reads the count when a tab closes, and a closed tab clears its draft. Do not use `setTabDirty` for
  it: that flag makes Ctrl+S save the tab as a query.
- The action bar test selects the actions by name (`ACTION_NAMES`): the page has other buttons with names now.

## Terminal and install panel

- **The terminal tab is a tool tab** (`tool: 'terminal'`), pinned and never persisted by its kind, and opens its shell only through
  `useKubeStream.start` (its generation counter is what stops a StrictMode double mount from leaving a shell behind). "Run in terminal" types the
  command after the output has been quiet for 400 ms.
- **The install panel keeps frames that arrive before the reply naming the install's stream** (`queuedRef`): a quick failure ends the stream
  first.

## Reachability (issue #280 K-6)

- **One banner at the top of every kube tab** (`KubeReachabilityBanner`, wrapped in `KubeTabWrapper` by every kind's view in `../index.ts`): renders role="status" text ("`<cluster name>` is not reachable since hh:mm. Showing what was last read.") when `connection.state === 'connected'` and `reachable.ok === false`; automatically disappears when reachable again.
- **Status bar precedence:** `connection.state` first (`disconnected`, `connecting`, `error`); only when `state === 'connected'` does `reachable.ok === false` turn the badge red (**Not reachable** in the popup, last error and since timestamp in the badge's tooltip) while keeping the server version; follow state says Paused while not reachable.
- **Recovery re-reads:** when `reachable` recovers (`not ok -> ok`), each open view (list, object page, Overview) re-reads ONCE after a random 0 to 3 s delay (`useReReadOnRecovery`) without bursts or loops.
- **Metrics server fallback:** when the cluster is not reachable, do not show the metrics-server "not installed or available" fallback banner or panel text; keep last numbers greyed (`opacity-50`).

## Log viewer

- **Log viewer controls and highlights** (`KubeLogsTab`, `KubeMergedLogsTab`): Wrap defaults on (`break-all whitespace-pre-wrap`), off uses `whitespace-pre` with horizontal scroll; Copy and Save… share `LogToolbarActions`; filter matches highlight terms wrapped in `<mark>`.

## Live sessions, forwards and quotas (issue #280 follow-ups)

- **Closing a shell or terminal tab with a live session asks first** (`guardKubeStreamClose`, `extensions/kubernetes/renderer/kubeCloseGuard.ts`, registered with
  `ctx.tabs.guardClose`, so every close path of the tabs store asks it). The tab publishes its state in `kubeLiveStreams.store` while the session is
  `starting` or `ready` and removes it on end and on unmount. It follows the terminals' "Don't ask again" setting (`terminalConfirmClose`).
- **The Forwards tab lists a forward that reports a `problem` under its own "Problem (n)" heading**, apart from "Running". A forward the
  cluster's worker lost is listed there with the reason until it is put back.
- **A ResourceQuota's Hard column is editable** (`cellEdits` on the Quotas table, path `spec.hard.<resource>`, a quantity control); Used and %
  are the controller's and stay read-only. A table with more than two columns and cell edits is drawn as a small grid of controls
  (`SectionTable`); the two-column Key/Value case keeps its list. Adding or removing a resource is not offered (edit the YAML).
