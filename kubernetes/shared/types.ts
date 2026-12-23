// ──────────────────────────────────────────────
// Kubernetes cluster types shared between main, the kube-worker utility process and renderer.
// ──────────────────────────────────────────────

import type { DbEnvironment } from '@shared/types/connection.types';

/**
 * The `dialect` column value of a Kubernetes cluster row. Like a remote host, a
 * cluster shares the `connections` table (sealed payload, sync, projects, master
 * key) but is not a `DialectId`, and nothing that expects a database connection
 * may ever be handed one.
 */
export const KUBE_CONNECTION_KIND = 'kubernetes';

/** How a kubeconfig user proves who they are. */
export type KubeAuthKind =
  /** A credential plugin (`aws eks get-token`, `gke-gcloud-auth-plugin`, kubelogin…). */
  | 'exec'
  | 'client-certificate'
  | 'token'
  /** A token read from a file on every request (projected service-account tokens). */
  | 'token-file'
  /** The legacy `auth-provider` (gcp, oidc, azure) whose refresh token the tool writes back into the file. */
  | 'auth-provider'
  | 'basic'
  | 'none';

/**
 * Where the credentials of a saved cluster come from.
 * - `sealed`: the sealed copy in the connection row is used as it is.
 * - `linked`: the file is re-read on connect (its credentials rotate), and the sealed copy is the
 *   fallback on a device that does not have the file.
 */
export type KubeCredentialSource = 'sealed' | 'linked';

/** A command a kubeconfig wants to run to get credentials. Never run until the user trusts its `hash`. */
export interface KubeExecPlugin {
  command: string;
  args: string[];
  /** `name=value`, in kubeconfig order. */
  env: string[];
  apiVersion?: string;
  /** sha256 over command, args, env and apiVersion: what a per-device approval is keyed on. */
  hash: string;
}

/**
 * One context of a kubeconfig, described without its credentials. This is all
 * the renderer ever sees of a kubeconfig that has not been saved.
 */
export interface KubeContextInfo {
  contextName: string;
  clusterName: string;
  userName: string;
  serverUrl: string;
  /** The context's default namespace, if it sets one. */
  namespace?: string;
  authKind: KubeAuthKind;
  /** Set when `authKind` is `exec`. */
  exec?: Pick<KubeExecPlugin, 'command' | 'args' | 'hash'>;
  /** `insecure-skip-tls-verify`: shown as a warning, never silently honoured. */
  insecureSkipTlsVerify: boolean;
  /** A loopback API server (kind, k3d, Docker Desktop): the row stays on this device. */
  loopback: boolean;
  isCurrent: boolean;
  /** What the importer would do for this context. */
  credentialSource: KubeCredentialSource;
  /** One line saying why `credentialSource` is `linked`; absent otherwise. */
  credentialNote?: string;
  /** Files the kubeconfig names that would be read and sealed; empty for pasted content. */
  referencedFiles: string[];
}

export type KubeImportSource =
  { type: 'content'; content: string } | { type: 'file'; path: string };

export interface KubeImportPreview {
  /** Opaque: pass it back to `kube:add` / `kube:update`. Held in main for a few minutes. */
  handle: string;
  /** Where the kubeconfig came from, for the dialog (a file name, or "Pasted kubeconfig"). */
  sourceLabel: string;
  contexts: KubeContextInfo[];
}

/** A kubeconfig found on this machine. */
export interface KubeLocalConfig {
  path: string;
  /** What to show: `~/.kube/config`. */
  label: string;
  contextCount: number;
}

/**
 * A saved cluster as the renderer sees it: no kubeconfig, no credentials. The
 * sealed copy stays in main; metadata derived from it is here for display.
 */
export interface KubeClusterConfig {
  id: string;
  name: string;
  kind: typeof KUBE_CONNECTION_KIND;
  contextName: string;
  serverUrl: string;
  authKind: KubeAuthKind;
  exec?: Pick<KubeExecPlugin, 'command' | 'args' | 'hash'>;
  insecureSkipTlsVerify: boolean;
  credentialSource: KubeCredentialSource;
  /** `~`-relative path of the kubeconfig re-read on connect, when `credentialSource` is `linked`. */
  linkedFile?: string;
  /** Namespace the cluster opens on. */
  defaultNamespace?: string;
  /** Refuses shells and every write in the worker. On by default for production. */
  readOnly: boolean;
  projects?: Array<{ id: string; name: string }>;
  color?: string;
  environment?: DbEnvironment;
  includeInDefault?: boolean;
  /** Set by `kube:list` when the master key could not open this row. */
  decryptionRequired?: boolean;
}

/** What the dialog sends to create or change a cluster. */
export interface KubeClusterDraft {
  /** Absent when creating. */
  id?: string;
  name: string;
  /** The import to take the credentials from. Absent on an edit that keeps the saved ones. */
  import?: { handle: string; contextName: string };
  /** Overrides the importer's choice of where credentials come from. */
  credentialSource?: KubeCredentialSource;
  defaultNamespace?: string;
  readOnly?: boolean;
  projects?: Array<{ id: string; name: string }>;
  color?: string;
  environment?: DbEnvironment;
  includeInDefault?: boolean;
}

// ── Talking to a cluster ─────────────────────

/** An API resource the cluster serves, from discovery. */
export interface KubeResourceInfo {
  /** `''` for the core group. */
  group: string;
  version: string;
  /** Plural, as used in URLs: `pods`, `deployments`. */
  resource: string;
  kind: string;
  singular: string;
  namespaced: boolean;
  verbs: string[];
  shortNames: string[];
}

/** Enough to find one object again, whatever the visible columns say. */
export interface KubeObjectRef {
  group: string;
  version: string;
  resource: string;
  kind?: string;
  namespace?: string;
  name: string;
  uid?: string;
}

export interface KubeTableColumn {
  name: string;
  type: string;
  description?: string;
  /** 0 is always shown; higher is a wide column `kubectl get -o wide` adds. */
  priority: number;
}

export type KubeCell = string | number | boolean | null;

/**
 * A list as the server prints it: the columns `kubectl get` shows, for every kind including custom
 * resources. `refs` is index-aligned with `rows`, so a row action never depends on a visible column.
 */
export interface KubeTableResult {
  resource: KubeResourceInfo;
  columns: KubeTableColumn[];
  rows: KubeCell[][];
  refs: KubeObjectRef[];
  /** Each row's whole object, index-aligned with `rows`, when the list asked for them. A Secret's data is never in it. */
  objects?: Array<Record<string, unknown>>;
  /** Pass back to fetch the next page. */
  continue?: string;
  /** Items left after this page, when the server knows. */
  remaining?: number;
  resourceVersion?: string;
}

export type KubeWatchType = 'ADDED' | 'MODIFIED' | 'DELETED';

export interface KubeWatchEvent {
  type: KubeWatchType;
  ref: KubeObjectRef;
  row: KubeCell[];
  /** The object, when the watch asked for it (`withObject`). A Secret's data is never in it. */
  object?: Record<string, unknown>;
}

/** What a watch pushes: a batch of events, or the news that the cache must be reloaded. */
export type KubeWatchBatch =
  | { id: string; watchId: string; kind: 'events'; events: KubeWatchEvent[] }
  | { id: string; watchId: string; kind: 'resync'; reason: string }
  | { id: string; watchId: string; kind: 'ended'; reason: string };

/**
 * Whether a cluster answers. Pushed on `kube:reachability` (to every window) when it changes, and asked
 * with `kube:reachability-get`. A cluster nobody has probed yet is reachable (no red flash at start-up).
 */
export interface KubeReachability {
  id: string;
  ok: boolean;
  /** When it last changed, in ms since the epoch. */
  since: number;
  /** Why it is not ok, in words a person can read; absent while ok. */
  error?: string;
}

export type KubeStepId = 'config' | 'plugin' | 'api' | 'identity' | 'permissions';
export type KubeStepState = 'ok' | 'warn' | 'error' | 'needs-approval' | 'skipped';

/** One step of connecting to a cluster, for the staged test in the dialog. */
export interface KubeConnectStep {
  id: KubeStepId;
  label: string;
  state: KubeStepState;
  detail?: string;
}

export interface KubeConnectResult {
  ok: boolean;
  steps: KubeConnectStep[];
  /** Set while a credential plugin waits for the user's approval. */
  pendingExec?: { command: string; args: string[]; env: string[]; hash: string };
  /** The server's version, e.g. `v1.30.4-eks-1234`. */
  serverVersion?: string;
  /** Who the cluster says this is, when it will say. */
  identity?: string;
  /** What the account may do; absent when it could not be asked. */
  canListNamespaces?: boolean;
}

export interface KubeSessionInfo {
  id: string;
  state: 'connecting' | 'ready' | 'error' | 'closed';
  message?: string;
}

// ── Searching a cluster ──────────────────────

/** One object in a cluster's search index: enough to find it again, and to open it. */
export interface KubeIndexEntry {
  group: string;
  version: string;
  resource: string;
  kind: string;
  /** Absent for a cluster-wide kind. */
  namespace?: string;
  name: string;
}

/** A search hit: an index entry, and which cluster it is in. */
export interface KubeIndexHit extends KubeIndexEntry {
  clusterId: string;
  clusterName: string;
  /** When the cluster's index was read, in epoch milliseconds. */
  indexedAt: number;
}

// ── Logs and shells ──────────────────────────

/** The pod a log or a shell is for. */
export interface KubePodRef {
  namespace: string;
  name: string;
}

export interface KubeLogOptions {
  container: string;
  follow: boolean;
  /** The log of the container's previous run (it restarted). */
  previous: boolean;
  /** The last N lines only. */
  tailLines?: number;
  timestamps: boolean;
  sinceSeconds?: number;
}

export interface KubeExecOptions {
  container: string;
  /** Defaults to a shell that exists: `bash`, else `sh`. */
  command: string[];
  cols: number;
  rows: number;
  /**
   * Absent or `true`: a terminal (one output stream, keystrokes in). `false`: no terminal and no input, stdout and
   * stderr told apart (`channel` on each `data` event). Only main sets this (the assistant's one-shot exec); the
   * `kube:exec-start` handler builds its options field by field and never passes it on from the page.
   */
  tty?: boolean;
}

/** What an open log or shell tells its window, on `kube:stream-event`. */
export type KubeStreamEvent =
  | {
      id: string;
      streamId: string;
      kind: 'data';
      data: string;
      /** Only a command run without a terminal says which output a chunk is. */
      channel?: 'stdout' | 'stderr';
    }
  | { id: string; streamId: string; kind: 'end'; reason?: string; exitCode?: number };

// ── Changing a cluster ───────────────────────

/** A change to the cluster. Every one is refused by a read-only cluster, in the worker. */
export type KubeWriteAction =
  /**
   * An edited manifest. What changed from `original` (the manifest the edit started from) is sent as a patch, as
   * `kubectl edit` does, so changes the cluster made meanwhile to other fields do not get in the way; a field the
   * cluster changed too is a conflict. `dryRun` asks what it would become, and changes nothing.
   */
  | { type: 'apply'; ref: KubeObjectRef; yaml: string; original: string; dryRun: boolean }
  | { type: 'delete'; ref: KubeObjectRef }
  /** Deployments, StatefulSets, ReplicaSets and ReplicationControllers. */
  | { type: 'scale'; ref: KubeObjectRef; replicas: number }
  /** Deployments, StatefulSets and DaemonSets: a new rollout, as `kubectl rollout restart`. */
  | { type: 'restart'; ref: KubeObjectRef }
  /**
   * Create objects from YAML (one or several documents, `---` separated), as `kubectl create -f`. A namespaced
   * object that names no namespace goes in `namespace`. `dryRun` asks the server whether it would accept them.
   */
  | { type: 'create'; yaml: string; namespace?: string; dryRun: boolean }
  /**
   * A small change to labels, annotations or spec (a Flux reconcile, an Argo CD refresh, suspend and resume): a
   * JSON merge patch of `metadata.annotations`, `metadata.labels` and `spec` only. Never a Secret.
   */
  | { type: 'patch'; ref: KubeObjectRef; patch: Record<string, unknown> }
  /**
   * Go back to an earlier revision of a Helm release by applying that revision's manifest and removing what only
   * the current one has (except objects marked `helm.sh/resource-policy: keep`), then recording a new revision. Hooks
   * are not run, so a release with rollback hooks is refused. `dryRun` returns the plan and changes nothing.
   * Main requires the release's name in `confirmName`.
   */
  | { type: 'helm-rollback'; namespace: string; release: string; revision: number; dryRun: boolean }
  /**
   * Set one key of a Secret to a new value (text), or add a key. A Secret is edited one key at a time, never as a
   * whole, so no call ever carries all of its values. Main requires the Secret's name in `confirmName`.
   */
  | { type: 'secret-set'; ref: KubeObjectRef; key: string; value: string }
  | { type: 'secret-delete-key'; ref: KubeObjectRef; key: string }
  /** Nodes. */
  | { type: 'cordon'; ref: KubeObjectRef; unschedulable: boolean }
  /**
   * A node: cordon it, then evict its pods (never the DaemonSets', never static pods). With `waitSeconds` (up to
   * 600) it waits, as `kubectl drain` does, retrying pods a disruption budget refuses and watching the others stop;
   * its progress arrives on `kube:stream-event` under the `progressId` of the `kube:write` call.
   */
  | { type: 'drain'; ref: KubeObjectRef; waitSeconds?: number };

export interface KubeWriteResult {
  /** One line for the user: what was done. */
  summary: string;
  /** For `apply`: the object as it is (or, on a dry run, would be), as YAML. */
  yaml?: string;
  /** Lines worth showing: what a drain evicted, skipped or could not. */
  details?: string[];
}

// ── Reaching a database through a cluster ────

/** What a database connection's `kubeTunnel` points at, inside the cluster. */
export interface KubeTunnelTarget {
  namespace: string;
  kind: 'service' | 'pod';
  name: string;
  /** The Service's port (or the pod's container port), by number or by name. */
  port: number | string;
}

// ── What this account may do (RBAC) ──────────

/** One rule from `SelfSubjectRulesReview`: what the signed-in account may do in a namespace. */
export interface KubeRbacRule {
  verbs: string[];
  apiGroups: string[];
  resources: string[];
  resourceNames: string[];
}

export interface KubeRbacRules {
  /** `''` is the cluster-wide review. */
  namespace: string;
  rules: KubeRbacRule[];
  /** URLs such as `/healthz`, not objects. */
  nonResourceRules: Array<{ verbs: string[]; urls: string[] }>;
  /** The server could not list everything (an authorizer that cannot enumerate). */
  incomplete: boolean;
  evaluationError?: string;
}

export interface KubeAccessCheck {
  verb: string;
  /** `''` for the core group. */
  group: string;
  resource: string;
  subresource?: string;
  namespace?: string;
  name?: string;
}

export interface KubeAccessAnswer {
  allowed: boolean;
  reason?: string;
}

/** Someone a binding gives access to, and the roles that say so. */
export interface KubeRbacSubject {
  kind: 'User' | 'Group' | 'ServiceAccount';
  name: string;
  /** For a ServiceAccount. */
  namespace?: string;
  /** `RoleBinding payments/app-admin → ClusterRole admin`, one entry per way the subject gets it. */
  via: string[];
  /** Set when every rule that grants it names specific objects (`resourceNames`) and so not the whole kind. */
  onlyNamed?: string[];
}

export interface KubeRbacWhoCan {
  check: KubeAccessCheck;
  subjects: KubeRbacSubject[];
  /** What could not be read (roles the account may not list), so the answer is partial. */
  warnings: string[];
}

// ── Forwarding ports to this computer ────────

/** What a forward reaches inside the cluster (the port is per pair). */
export type KubeForwardTarget = Omit<KubeTunnelTarget, 'port'>;

/** One forwarded port: `local` on 127.0.0.1 (0 picks a free one) to `remote` on the Service or pod. */
export interface KubeForwardPair {
  local: number;
  remote: number | string;
}

/** A forward that is listening now. */
export interface KubeActiveForward {
  forwardId: string;
  target: KubeForwardTarget;
  /** As bound: no zero ports. */
  pairs: KubeForwardPair[];
  /** What the cluster said went wrong on a connection to it lately (the login may not forward ports, the pod is gone…). */
  problem?: string;
}

/** A forward the user keeps to start again. Local to this device; never synced. */
export interface KubeSavedForward {
  id: string;
  name: string;
  target: KubeForwardTarget;
  pairs: KubeForwardPair[];
}

// ── Metrics (metrics-server) ─────────────────

export interface KubeMetricsRow {
  /** Absent for a node. */
  namespace?: string;
  name: string;
  /** CPU in use, in millicores. */
  cpuMilli: number;
  memoryBytes: number;
  /** For a node: what it can give to pods, to show use as a share. */
  allocatable?: { cpuMilli: number; memoryBytes: number };
  /** For a pod: its containers' share. */
  containers?: Array<{ name: string; cpuMilli: number; memoryBytes: number }>;
}

/** The current use of pods or nodes, as `kubectl top` reads it. */
export interface KubeMetrics {
  kind: 'pods' | 'nodes';
  /** False when the cluster has no metrics-server (or this account may not read it); see `reason`. */
  available: boolean;
  reason?: string;
  /** When it was read, epoch milliseconds. */
  readAt: number;
  rows: KubeMetricsRow[];
}

// ── Metrics sources: metrics-server and Prometheus ──

/** Where a cluster's charts take their numbers from. `auto` is Prometheus when the cluster has one, else metrics-server. */
export type KubeMetricsSource = 'auto' | 'prometheus' | 'metrics-server' | 'none';

/** How a Prometheus is found: the usual installs have a known Service; `auto` looks for one. */
export type KubePromProvider =
  'auto' | 'helm-14' | 'helm' | 'lens' | 'prometheus-operator' | 'stacklight';

export type KubeMetricCategory = 'cpu' | 'memory' | 'network' | 'filesystem';

/** A cluster's metrics settings. Kept on this device, per cluster (nothing in it is a secret). */
export interface KubeMetricsConfig {
  source: KubeMetricsSource;
  provider: KubePromProvider;
  /** The Prometheus Service speaks HTTPS (the API server proxy is told `https:`). */
  useHttps: boolean;
  /** Prefix Prometheus is served under (`/prometheus`), empty for none. Starts with `/`, no spaces. */
  pathPrefix: string;
  /** How often a live chart reads again, in seconds; 0 is manual. */
  refreshSeconds: number;
  hiddenCategories: KubeMetricCategory[];
  /** Leave out series without a container label (`container!=""`); the fix when figures are doubled. */
  filterEmptyContainers: boolean;
}

/** What a Prometheus chart is about. Pod names are exact (`pods`), a whole namespace is one scope, a node is by its name. */
export type KubePromTarget =
  | { kind: 'pods'; namespace: string; pods: string[] }
  | { kind: 'namespace'; namespace: string }
  | { kind: 'node'; node: string };

/** How far back a Prometheus chart reaches: hours, days (`48h`), a week, a month (30 days) or two. */
export type KubePromRange = '1h' | '2h' | '4h' | '24h' | '48h' | '1w' | '1mo' | '2mo';

/** The part of {@link KubeMetricsConfig} a query needs. */
export type KubePromConnection = Pick<
  KubeMetricsConfig,
  'provider' | 'useHttps' | 'pathPrefix' | 'filterEmptyContainers'
>;

export interface KubePromRangeRequest extends KubePromConnection {
  id: string;
  target: KubePromTarget;
  range: KubePromRange;
}

/**
 * One chart series by `<category>.<name>`, every value aligned with `times`. Units are SI and raw, the renderer formats them:
 * CPU in cores, memory and filesystem in bytes, network in bytes per second. `null` is a gap.
 */
export type KubePromSeriesKey =
  | 'cpu.usage'
  | 'cpu.requests'
  | 'cpu.limits'
  | 'cpu.allocatable'
  | 'memory.usage'
  | 'memory.requests'
  | 'memory.limits'
  | 'memory.allocatable'
  | 'network.rx'
  | 'network.tx'
  | 'filesystem.usage'
  | 'filesystem.limit';

export interface KubePromRangeResult {
  /** False when no Prometheus could be reached or it had nothing for this target; see `reason`. Never thrown. */
  available: boolean;
  reason?: string;
  /** Where the numbers came from, `monitoring/prometheus-k8s:9090`. */
  source?: string;
  /** Epoch milliseconds, ascending. */
  times: number[];
  series: Partial<Record<KubePromSeriesKey, Array<number | null>>>;
  /**
   * Per-pod usage breakdown for pods targets with >= 2 pods, and for namespace targets.
   * Only computed for 'cpu' and 'memory'.
   * The 7 busiest pods by latest non-null value plus an 'others' entry when there are more than 8 (the stacked chart draws at most 8 series).
   */
  perPod?: Partial<Record<'cpu' | 'memory', Record<string, Array<number | null>>>>;
  /**
   * For a node target: what its `cpu.usage` and `memory.usage` measure. `node` is the host's own figure (node-exporter, close to
   * `kubectl top node`); `containers` is the sum of its containers (cAdvisor), which is lower because the host uses more than they do.
   */
  usageBasis?: Partial<Record<'cpu' | 'memory', 'node' | 'containers'>>;
  readAt: number;
}

export interface KubePromTestRequest extends KubePromConnection {
  id: string;
  /** Forget the Service found earlier and look again. */
  redetect?: boolean;
}

export interface KubePromTestResult {
  ok: boolean;
  latencyMs?: number;
  /** The Service that answered. */
  source?: string;
  error?: string;
}

// ── Helm releases (read from the cluster, no helm binary) ──

export type KubeHelmStatus =
  | 'deployed'
  | 'superseded'
  | 'failed'
  | 'uninstalled'
  | 'uninstalling'
  | 'pending-install'
  | 'pending-upgrade'
  | 'pending-rollback'
  | 'unknown';

/** One revision of a release, as recorded in the cluster. */
export interface KubeHelmRevision {
  revision: number;
  status: KubeHelmStatus;
  chart: string;
  chartVersion: string;
  appVersion: string;
  /** ISO time of the last deployment of this revision. */
  updated: string;
  description: string;
}

/** A release in the list: its latest revision. */
export interface KubeHelmRelease extends KubeHelmRevision {
  name: string;
  namespace: string;
}

export interface KubeHelmReleaseDetail extends KubeHelmRelease {
  notes: string;
  /** The values the user supplied, as YAML (`helm get values`). */
  userValues: string;
  /** The chart's defaults merged with the user's, as YAML (`helm get values --all`). */
  allValues: string;
  /** What was installed, as YAML (`helm get manifest`). */
  manifest: string;
  /** Hooks the release defines: name, kind and the events they run on. */
  hooks: Array<{ name: string; kind: string; events: string[] }>;
  history: KubeHelmRevision[];
}

// ── kubectl installation (when missing on PATH) ──

export interface KubectlInstallCommand {
  id: string;
  label: string;
  shell: 'bash' | 'powershell';
  command: string;
  needsAdmin: boolean;
  note?: string;
}

export interface KubectlInstallOptions {
  platform: string;
  arch: string;
  supported: boolean;
  unsupportedReason?: string;
  commands: KubectlInstallCommand[];
  managed?: { version: string; path: string };
}

// ── Cluster terminal ─────────────────────────

export interface KubeTerminalStatus {
  /** The cluster is a production cluster: opening a shell asks for its name (main asks again). */
  production?: boolean;
  enabled: boolean;
  refused?: string;
}
