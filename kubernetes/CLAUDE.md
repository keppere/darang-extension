# extensions/kubernetes/ — Kubernetes cluster rules

`dialect = 'kubernetes'`, typed as `KubeClusterConfig`, **never** part of `DbDialect`. Like an SSH host it
gets the sealed payload, sync, projects and master-key rotation for free, and `connection:list` filters it
out (`nonDatabaseKinds()` in `SealedConnectionStore.ts`, read from each manifest's `connectionKinds`).

## The extension

- `main/` holds everything that runs in Node: the handlers (`handlers.ts`, registered with `ctx.ipc` in `main/index.ts`), the
  clusters' sessions (`kubeSessions.ts`), the client and the `kube-worker` (`kube.worker.ts`), the local kubectl, the cluster
  terminal's `TerminalManager` (`terminal/`), and the repositories of its local tables. The extension is a package
  (`kubernetes-<version>-any.dxt`): the `kube-worker` is the manifest's one `workers` entry, bundled by `npm run ext:build` and
  forked through `ctx.workers` (`setKubeWorkers`). The shells run in the host's `pty-worker` (`@host/main/terminal`,
  `electron/terminal/`), so the package ships no native code (plan decision 14). `@kubernetes/client-node`, `ws` and `yaml` are
  bundled into the package (devDependencies); Monaco (`YamlBox`, an async host module) and ECharts come from the host.
- The `kube:` channels and events are declared in `shared/ipc.ts`; the renderer reaches them through `extensionInvoke` /
  `onExtensionEvent` (`src/bridge/kube.api.ts`), never a preload block.
- Its tables are `localTables` (`shared/localTables.ts`) with `purgeWithConnection`, which `SealedConnectionStore.remove` and
  `MasterKeyService`'s reset read: a new table keyed by a cluster declares it there, and nothing in core changes.
- The database tunnel is `kubeTunnelProvider`, registered with `ctx.tunnels`; `ctx.sessions.onCloseAll` closes the clusters and
  terminals on a master-key reset or a workspace switch, and `deactivate` stops kubectl runs and terminals at quit.
- `renderer/` holds the clusters store, the bridge, the seven tab kinds and their views (rules in `renderer/CLAUDE.md` and
  `renderer/components/CLAUDE.md`). Core reaches it
  only through the kind lists: the launcher (`renderer/launcher/`), the tunnel picker (`connection/kubeTunnelSource.tsx`), the Metrics
  settings page and the assistant's `open_kube` (`shared/ai.ts`, `renderer/kubeAiActions.ts`).
- `kubernetes` is an extension connection kind: `renderer/connection/` (dialog kind, sections, what a pasted kubeconfig is),
  `kubeKindItems.ts`, `home/`, `kubeSidebarSection.tsx`, all in its `KindRendererPack`. It has no navigator root.
- `main/ai/` is the assistant's side: `kubeAccess.ts` (registered with `ctx.ai.registerAccess('kubernetes', …)`), `kubeTools.ts` and
  `promptHint.ts` (`ctx.ai.registerTools`). The classifiers are in `shared/`: `kubePolicy.ts` (`assessKubeOperation`),
  `kubectlPolicy.ts` (`assessKubectl`) and `kubectlArgs.ts`. Core's `assessShellCommand` reaches `assessKubectl` through
  `kubeKindCore.shellClassifiers` (`shared/kindCore.ts`), so `kubectlPolicy.ts` imports only `@host/shared/shellRisk`, never `@host/shared/aiPolicy`.

## A kubeconfig is credentials

- **The renderer never receives a kubeconfig.** `kube:import-preview` returns `KubeContextInfo` metadata;
  the parsed document waits in main (`importSessions.ts`, a few minutes, then gone) and the sealed copy is
  built at save from the one context the user picked. `kube:list` returns `KubeClusterConfig`, derived
  from the saved copy by `toClusterConfig`. Test new fields against `JSON.stringify(...)` containing no token.
- **A pasted kubeconfig may not name files.** `tokenFile: ~/.ssh/id_ed25519` would be read and sent to the
  server as a bearer token. `buildMinimalConfig` throws for any file reference unless the kubeconfig was
  chosen from disk (`fromFile`), and then lists the files in the preview (`referencedFiles`) and inlines them.
- One saved cluster is one context: `buildMinimalConfig` keeps the chosen context, its cluster and user
  only, with every file reference inlined, so the row works on another device and unpicked credentials are
  never sealed.
- Credentials that go stale (legacy `auth-provider`, a JWT expiring within 7 days, `tokenFile`) get
  `credentialSource: 'linked'`: the file is re-read on connect and the sealed copy is the fallback.
  A pasted kubeconfig cannot be linked.

## Credential plugins (`exec`)

A kubeconfig names a command to run, and a synced one can come from another device. `describeExec` hashes
command, args, env and apiVersion; an approval is `(userId, connectionId, hash)` in `kube_exec_trust`
(`KubeExecTrustRepository`), per device and never synced. Darang runs approved plugins itself and strips the
`exec` stanza from what client-node loads (phase 2); client-node's own spawn is synchronous and cannot ask.
`kube_exec_trust` is purged with its connection (`purgeWithConnection`)
and cleared when `kube:update` replaces the credentials.

## Logs and shells (streams)

- A log or shell is a **stream** owned by the window that opened it (`KubeSessionManager.streams`, keyed by the
  webContents id). Only that window may write, resize or stop it; a reload or closing the window stops them.
- **The read-only switch is enforced in the worker** (`workerHost` refuses `exec` when `open` said `readOnly`), not
  only in the buttons. Changing the switch in `kube:update` closes the worker so it restarts under the new value.
  A **production** cluster additionally needs `confirm` === the cluster's name in `kube:exec-start`.
- Exec runs through client-node's `Exec` with a `TerminalOutput` that carries raw bytes: decode them with one
  `StringDecoder`, never `chunk.toString()` per frame (a character can be split across frames). A non-zero exit
  arrives as a `Failure` status carrying an `ExitCode` cause: that is the command's answer, not an error.
- The first events of a stream can reach the page before the reply that names it. `extensions/kubernetes/renderer/useKubeStream.ts` keeps
  them; any new consumer goes through it.
- The fake API server (`testing/fakeApiServer.ts`) speaks `v4.channel.k8s.io` for exec and serves `/log`; extend it
  rather than mocking the client.

## Changes (writes)

- **One channel, `kube:write`, one switch.** `workerHost` refuses every write when the cluster is read-only; main
  validates the action's shape (type, refs, counts) and, on a production cluster, requires the cluster's name in
  `confirm` (except for a dry run). Add a new change as a new `KubeWriteAction` variant, never a new channel.
- **An edit is a merge patch of what the user changed, as `kubectl edit` sends it** (`mergePatch(original, edited)`,
  `writes.ts`), not an apply and not a replace. An apply keeps fields other managers own, so a removed field would come
  back; a replace conflicts whenever a controller touches the object's status (a Deployment does constantly, which a
  real k3s showed at once). With a patch only the edited fields are sent, and it is a conflict (409) only when the
  cluster changed _one of those fields_ since `original` was read. A manifest that names another object or changes
  its uid is refused.
- **A Secret is never edited**: the YAML on screen has masks for values. Checked by spelling and by the kind the server
  reports.
- A drain asks pods to leave (eviction API); it does not wait for them, and a 404 is only "gone" after looking at the pod.

## Tunnels (port-forward for a database connection)

- The tunnel is a private socket (`utils/privateEndpoint.ts`, shared with SSH) that **the cluster's own worker listens
  on**. The DB worker is handed only `tunnelSocketPath` by `WorkerProxyAdapter`, so no credential crosses and no adapter
  knows about Kubernetes. `WorkerProxyAdapter` drops any `tunnelSocketPath` that arrives with the config: only a tunnel of
  ours sets one.
- A Service is resolved through its EndpointSlices to a **ready** pod, again for new connections (briefly cached), so a
  rollout is survived; the first resolve happens at open, so a Service with nothing behind it fails the connect itself.
- A tunnel is not a change to the cluster, so the read-only switch does not gate it.
- Which databases may use a tunnel is the dialect's own `supportsSshTunnel`, asked in main (`canUseTunnel`), where a dialect's
  package is loaded before its connection opens. `LEASE_DIALECT` is the exception: a tunnel the API Client borrows names
  `postgresql`, installed or not. In the window a package loads only on first use, so "Open as database…" keeps a list
  (`TUNNEL_DATABASES`), which a test compares with the capabilities.
- Errors carry `code: 'KUBE_TUNNEL'` and start "Kubernetes tunnel:" so the connection test files them under "tunnel".

## Sync

The server returns cluster rows only for `?include=kubernetes` and names the kinds it honoured in
`X-Darang-Included` (`services/connectionKinds.ts`). A pull never cleans up a kind the server did not
name: a server that knows `ssh` but not `kubernetes` returns no clusters, and treating that as "deleted on
another device" would wipe them all. No header means a pre-header server: SSH only.

## Tests

`kubeconfig.host.test.ts` is the importer's contract; keep its injected `KubeconfigFiles` fakes, never the real
home directory. Handler tests (`main/handlers.host.test.ts`) run the real handlers against an in-memory
database with real encryption, so they are slow (scrypt) and set a 30 s timeout.

## V2 (issue #273)

- **Edits are strategic merge patches for built-in kinds** (`client/patch.ts`): lists with a merge key (`containers`,
  `env`, `volumes`, `ports`…) are patched item by item, and the conflict check walks the same item paths
  (`containers[name=web].image`). A custom resource gets a JSON merge patch. A set-like list (`finalizers`,
  `ownerReferences`) is never said strategically (the server merges it as a set, so shortening it removes nothing):
  the edit falls back to a merge patch. A 415 falls back too.
- **A Secret is changed one key at a time** (`secret-set`, `secret-delete-key`); no call carries all values, and main needs
  the Secret's name in `confirmName` on any cluster. Do not add a bulk reveal or a whole-Secret edit.
- **A change that takes a while reports on a stream the window chose** (`progressId` on `kube:write`, events on
  `kube:stream-event`); stopping that stream aborts the wait in the worker (a drain's). Closing the window stops it too.
- **`dryRun` must be exactly `true` to skip the production confirmation.** `checkWrite` refuses a non-boolean.
- **Helm is read from the cluster** (`client/helm.ts`): `sh.helm.release.v1.<name>.v<N>` Secrets, base64(gzip(JSON)).
  The release Secret never reaches the renderer. A rollback applies the older manifest (server-side apply, dry-run
  first, deletes dry-run too), keeps `helm.sh/resource-policy: keep` objects (on the manifest or the live object),
  refuses a release with `pre-rollback` or `post-rollback` hooks, and writes a new revision plus a `superseded` mark
  so `helm` reads the history. Test encoding against `encodeRelease`/`decodeRelease`, which mirror Helm's.
- **Local forwards listen on `127.0.0.1` only** (`client/forward.ts`, one tunnel listener per pair); a failed pair closes
  the ones already open. `kube_forwards` and `kube_local_flags` are local-only, keyed by `connectionId`, and purged with it (`purgeWithConnection`
  in `main/localTables.ts`).
- **The local kubectl runs in main, not in the worker** (`kubectl.ts`), because it needs the credentials on disk. A
  command is split without a shell; only kubectl's own verbs run (no plugins), `config` and credential/target flags are
  refused, and a read-only cluster allows only looking verbs. The kubeconfig exists for one command: written `0600` in a
  `0700` directory (an `icacls` ACL on Windows), removed on `close` (never while the process runs), at quit, and by a
  startup sweep. The opt-in is a local flag; **never** put it in the sealed cluster fields (it would sync).
- **Code that main imports must not import `@kubernetes/client-node`** (it belongs to the worker bundle):
  `client/targetCheck.ts` holds the checks main needs for that reason.
- **Read a kubectl flag the way kubectl does** (`forbiddenFlag` in `kubectl.ts`): pflag takes `-sURL` as `-s URL` and `-AsURL` as
  `-A -s URL`, and kubectl reads `--certificate_authority` as `--certificate-authority`. Checking the whole word against the list
  let both through (UAT U-1). A new boolean short flag kubectl adds goes in `BOOLEAN_SHORT_FLAGS`, or `-<flag>s<url>` hides a `-s`.
- **A local forward has no caller to hand an error to**: the worker keeps what its tunnels reported and `forward-list` returns it as
  `problem`; the Forwards tab polls for it. A refused upgrade is worded by `tunnelErrorText` (the `ws` library says "Unexpected server
  response: 403").

## Objects in list rows and watch events

- A list asked with `withObjects` (and a watch asked with `withObject`) carries each row's whole object (`includeObject=Object`). **A Secret's
  values never leave with it**: `stripSecret` (`client/redact.ts`) keeps the key names and replaces every value and the last-applied
  annotation with `<redacted>`, on list pages, watch events and object reads (a test per path). Table rows and watch frames carry `kind`
  (checked on a real k3s), which is how a Secret is told.
- A watch with `name` follows one object (`fieldSelector=metadata.name=`); main validates it like every other input. It is started without a
  `resourceVersion` (see `extensions/kubernetes/renderer/components/CLAUDE.md`).

## Prometheus (metrics source)

- **Transport:** Prometheus is reached strictly through the API server's service proxy (`GET .../services/<scheme>:<name>:<port>/proxy<prefix>/api/v1/query_range`), never `kubectl port-forward` or child processes.
- **No injection:** every name passes `assertDnsName` and is escaped (`promString`, `promRegex`); `pathPrefix` matches `^(/[A-Za-z0-9._~-]+)*$` and must not contain `..`. Validated in main and in the worker.
- **Security:** never forward or render raw response bodies from Prometheus or proxy errors: status codes and our wording only.
- **Errors:** 403 is reported as proxy access refusal; 404/503 evicts the cached Service. Missing Prometheus returns `available: false` with explanation in words; never throws to the renderer.

## Installing kubectl (`kubectlInstall.ts`)

- Official binary only: version from `stable.txt` (trimmed, `^v\d+\.\d+\.\d+$`), HTTPS, hosts on one allowlist (checked again at every
  redirect), a size cap, the SHA-256 from the same origin compared in constant time, **never run before it matches** (then once, `version --client`), moved
  into `<userData>/kubectl/<version>/` with older versions removed. The temp file keeps `.exe` on Windows. A kubectl on the PATH wins over the managed copy.
- The progress and the end of an install go to the asking window as `kube:stream-event` frames with an empty cluster id, so a consumer matches by `streamId`.

## The assistant's cluster access (`main/ai/kubeAccess.ts`, AI harness v2 plan section C)

- **Read and dry-run by default; policy lives in the caller.** `createKubeAccess` reads through `kubeSessions.request` and writes through
  `kubeSessions.write`, and decides nothing about approval: `shared/kubePolicy.ts` classifies, the caller asks and passes the typed
  names back (`confirm` = the cluster's name, `confirmName` = the Secret's or release's). Missing names come back as `confirm-required`
  with `confirmWith`; a read-only cluster as `read-only` (even for a preview: the worker refuses every write). The rules are the page's, from
  one place: `accessRules.ts` (`checkWrite`, `nameConfirmationProblem`, `productionConfirmProblem`, `isDryRunWrite`), used by `main/handlers.ts` too.
- **Secrets are never revealed, and the worker's reveal call is not in the assistant's code** (a test greps every file of `main/ai/` for it). `get` masks a Secret
  again in main, and ConfigMap values, container `env` values and arguments and the last-applied annotation too (`kubeRedact.ts`); `kubectl`
  refuses any word that names Secrets, because base64 values would get through `redactSecrets`. A `secret-set` description carries the size of the value, never the value.
- **One-shot logs, exec and kubectl collect in main, not in a window.** A stream may carry a `sink` (`KubeSessionManager.startStream`, owner
  `IN_PROCESS_OWNER`) and a local kubectl run under that owner is read through `inProcess.ts`; the renderer's streams are untouched. `collectOneShot`
  (`oneShot.ts`) ends on the stream's end, the deadline, an abort or the byte cap and stops the stream in every case. Exec runs with `tty: false`
  (stdout and stderr apart, `channel` on the event); only main can set `tty`, since `kube:exec-start` builds its options field by field.
- **The cluster is shared with the app.** `kubeAccessDeps.ts` leases it: a worker the assistant started is closed when its last access is
  released, unless a window watches or reads it; a worker the app already had open is left alone. An unapproved credential plugin is `needs-user`.

## When a cluster's worker dies (issue #280 follow-ups, K-21)

- **A local forward outlives its worker's process, not its worker's death silently.** `KubeSessionManager.forwards` keeps each
  forward as it was bound (real local ports). On an unexpected exit they become `interrupted` and `onWorkerLost` asks the handler layer
  (`registerKubeHandlers`) to open the cluster again once; `clusterSession.connect` then calls `restoreForwards`, and the same ports come
  back. A forward that cannot be put back stays in `kube:forward-list` with a `problem` saying why (the Forwards tab lists it under "Problem").
  A deliberate `close()` forgets forwards; `abandon()` (a failed connect) keeps them for the next try. A second death within 10 s is not
  retried: the forward says so instead of looping. The idle sweeper never closes a worker that holds forwards.
- **A database connection through the cluster follows the cluster's worker** (UAT F-1, F-2). A tunnel belongs to the worker that
  opened it (`WorkerEntry.tunnels`), and `tunnelState` says `live`, `closed` (no worker) or `reopened` (another worker now).
  `WorkerProxyAdapter` asks before each request: a closed cluster fails with "Kubernetes tunnel: the cluster … is closed" instead of a
  socket error, and a reopened one gets a new tunnel and a reconnect, once, shared by concurrent requests. When the DB worker itself
  ends, the adapter says "the connection through the cluster was lost… Connect again", not "Background database process is not active."
- **Discovery is retried and a partial read does not stick** (`KubeClient.discover`): a group that fails for a reason that may pass (no
  answer, a timeout, 429/502/504) is asked again with a short backoff; a read that still misses one is believed for 30 s only. A 503 from a
  dead aggregated API (metrics) is not retried and not "partial".
- **A node's usage says what it measures.** `promqlCandidates` puts the host's own series (node-exporter) before the sum of the containers
  (cAdvisor) for `cpu.usage` and `memory.usage`, as `kubectl top node` reads; the result carries `usageBasis` (`node` or `containers`) and the
  value line prints it.

## Windows (found by code reading; the pure parts are tested on any OS)

- `splitCommandLine` keeps backslashes on Windows (a path is not an escape; only a quote is). `writePrivateKubeconfig` reduces the ACL by SID
  (`whoami /user`, 5 s bound), and goes on in the user's own profile if `icacls` fails; elsewhere it refuses. `findKubectl` never returns a
  `.cmd`/`.bat` (Node cannot start one without a shell). The plugin path includes `~/.local/bin` on Windows, the environment passes
  `SystemDrive`, `PSModulePath`, `ComSpec`, `PATHEXT` and `windir`. A Helm release inflates to at most 64 MiB, and a buffered API answer is
  capped at 256 MB (`KubeHttp.text`). W-2, W-4 and the terminal on a real Windows machine are still to be run there.
