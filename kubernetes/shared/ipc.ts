import type {
  KubeStreamEvent,
  KubeWatchBatch,
  KubeClusterConfig,
  KubeClusterDraft,
  KubeConnectResult,
  KubeImportPreview,
  KubeIndexHit,
  KubeImportSource,
  KubeReachability,
  KubeLocalConfig,
  KubeExecOptions,
  KubeLogOptions,
  KubeObjectRef,
  KubePodRef,
  KubeWriteAction,
  KubeWriteResult,
  KubeResourceInfo,
  KubeTableResult,
  KubeAccessAnswer,
  KubeAccessCheck,
  KubeHelmRelease,
  KubeHelmReleaseDetail,
  KubeMetrics,
  KubePromRangeRequest,
  KubePromRangeResult,
  KubePromTestRequest,
  KubePromTestResult,
  KubeActiveForward,
  KubeForwardPair,
  KubeForwardTarget,
  KubeSavedForward,
  KubeRbacRules,
  KubeRbacWhoCan,
  KubectlInstallOptions,
  KubeTerminalStatus
} from '@ext/kubernetes/shared/types';

// The Kubernetes extension's IPC, merged into the core contract. Every channel and event
// here starts with `kube:`, the prefix the manifest declares; the renderer reaches them through the generic `ext` bridge.
declare module '@shared/types/ipc.types' {
  interface IpcChannels {
    // ── Kubernetes clusters ──
    // A cluster is a `connections` row like an SSH host. Nothing here ever returns a kubeconfig:
    // the renderer sees metadata, and the credentials stay sealed in main.
    /** Kubeconfig files on this machine, with their context counts. Reads them; runs nothing. */
    'kube:detect-local': { req: void; res: KubeLocalConfig[] };
    /** Read a pasted or chosen kubeconfig and describe its contexts. The credentials wait in main behind `handle`. */
    'kube:import-preview': { req: { source: KubeImportSource }; res: KubeImportPreview };
    'kube:list': { req: void; res: KubeClusterConfig[] };
    'kube:add': { req: KubeClusterDraft; res: KubeClusterConfig };
    'kube:update': { req: KubeClusterDraft & { id: string }; res: KubeClusterConfig };
    'kube:remove': { req: { id: string }; res: void };
    /** Open the cluster in its own worker and walk the steps of reaching it. */
    'kube:connect': { req: { id: string }; res: KubeConnectResult };
    /**
     * The same walk for a cluster that is not saved yet (`import`) or already is, without leaving a
     * connection behind. `id` is the id the dialog will save under, so an approval carries over.
     */
    'kube:test': {
      req: { id: string; import?: { handle: string; contextName: string } };
      res: KubeConnectResult;
    };
    'kube:disconnect': { req: { id: string }; res: void };
    /**
     * Let this device run the cluster's credential plugin. `hash` has to be the one the preview or the
     * saved cluster shows, so a compromised page cannot approve a command the user was never shown.
     */
    'kube:trust-exec': {
      req: { id: string; hash: string; import?: { handle: string; contextName: string } };
      res: void;
    };
    'kube:discover': { req: { id: string; refresh?: boolean }; res: KubeResourceInfo[] };
    'kube:namespaces': { req: { id: string }; res: string[] };
    'kube:list-resources': {
      req: {
        id: string;
        key: Pick<KubeResourceInfo, 'group' | 'version' | 'resource'>;
        namespace?: string;
        limit?: number;
        continue?: string;
        /** Ask the server for each row's whole object (`includeObject=Object`): the columns of a kind benPocket has a table for are built from it. */
        withObjects?: boolean;
        /** Filter rows by labels (`app=web`, `env in (prod,stage)`). */
        labelSelector?: string;
        /** Filter rows by fields (`spec.nodeName=worker-1`). */
        fieldSelector?: string;
      };
      res: KubeTableResult;
    };
    /** An object as YAML or JSON. Secret values are masked; see `kube:reveal-secret`. */
    'kube:object': {
      req: { id: string; ref: KubeObjectRef; format: 'yaml' | 'json' };
      res: string;
    };
    'kube:reveal-secret': { req: { id: string; ref: KubeObjectRef; key: string }; res: string };
    'kube:events': { req: { id: string; ref: KubeObjectRef }; res: KubeTableResult };
    /** Batches arrive on `kube:watch-batch`. */
    'kube:watch-start': {
      req: {
        id: string;
        key: Pick<KubeResourceInfo, 'group' | 'version' | 'resource'>;
        namespace?: string;
        resourceVersion?: string;
        /** Follow only the object with this name (`fieldSelector=metadata.name=`): an object page's own watch. */
        name?: string;
        /** Each event carries the object (Secret data removed), not just its table row. */
        withObject?: boolean;
        /** Filter watch events by labels (`app=web`, `env in (prod,stage)`). */
        labelSelector?: string;
        /** Filter watch events by fields (`spec.nodeName=worker-1`). */
        fieldSelector?: string;
      };
      res: { watchId: string };
    };
    /**
     * The local kubectl for a cluster: whether the binary is found and whether this device has switched it on (a
     * per-device choice that never syncs).
     */
    'kube:kubectl-status': {
      req: { id: string };
      res: { installed: boolean; path?: string; enabled: boolean };
    };
    'kube:kubectl-enable': { req: { id: string; enabled: boolean }; res: void };
    /**
     * Run one `kubectl` command (a line, split without a shell) against the cluster. Output arrives on
     * `kube:stream-event`. A read-only cluster allows only commands that look; a production one needs `confirm` ===
     * its name.
     */
    'kube:kubectl-start': {
      req: { id: string; line: string; confirm?: string };
      res: { streamId: string };
    };
    'kube:kubectl-stop': { req: { id: string; streamId: string }; res: void };
    /**
     * The local cluster terminal: whether this device has switched it on (a per-device choice that never syncs)
     * and whether opening one is refused (e.g. read-only clusters cannot open a terminal).
     */
    'kube:terminal-status': {
      req: { id: string };
      res: KubeTerminalStatus;
    };
    'kube:terminal-enable': { req: { id: string; enabled: boolean }; res: void };
    /**
     * Open a local shell for the cluster with KUBECONFIG set. Output arrives on `kube:stream-event`.
     * Refused on read-only clusters; a production cluster needs `confirm` === its name.
     */
    'kube:terminal-open': {
      req: { id: string; cols: number; rows: number; confirm?: string };
      res: { streamId: string };
    };
    /** Options and commands for installing kubectl when none is on PATH. */
    'kube:kubectl-install-options': {
      req: void;
      res: KubectlInstallOptions;
    };
    /** Start downloading and installing an app-managed kubectl. Progress arrives on kube:stream-event. */
    'kube:kubectl-install': {
      req: void;
      res: { streamId: string };
    };
    /** Cancel an app-managed kubectl installation in progress. */
    'kube:kubectl-install-cancel': {
      req: { streamId: string };
      res: void;
    };
    /** Helm releases (the latest revision of each), read from the cluster without helm. */
    'kube:helm-releases': { req: { id: string; namespace?: string }; res: KubeHelmRelease[] };
    /** One release: values, manifest, notes and history. `revision` shows an earlier one. */
    'kube:helm-release': {
      req: { id: string; namespace: string; name: string; revision?: number };
      res: KubeHelmReleaseDetail;
    };
    /** CPU and memory in use now. `available: false` (not an error) for a cluster without metrics-server. */
    'kube:metrics': {
      req: { id: string; kind: 'pods' | 'nodes'; namespace?: string };
      res: KubeMetrics;
    };
    /** Range metrics from Prometheus through the API server service proxy. */
    'kube:prom-range': {
      req: KubePromRangeRequest;
      res: KubePromRangeResult;
    };
    /** Probe whether Prometheus is reachable with the given cluster settings. */
    'kube:prom-test': {
      req: KubePromTestRequest;
      res: KubePromTestResult;
    };
    /** What the signed-in account may do in a namespace (empty: cluster-wide). */
    'kube:rbac-rules': { req: { id: string; namespace: string }; res: KubeRbacRules };
    /** May the signed-in account do this? */
    'kube:rbac-can': { req: { id: string; check: KubeAccessCheck }; res: KubeAccessAnswer };
    /** Who the cluster's roles and bindings let do this. Reads roles and bindings; changes nothing. */
    'kube:rbac-who-can': { req: { id: string; check: KubeAccessCheck }; res: KubeRbacWhoCan };
    /**
     * Listen on 127.0.0.1 and lead to a Service or pod (`local` 0 picks a free port). Lives until closed or the
     * cluster is disconnected. Not a change to the cluster, so the read-only switch does not gate it.
     */
    'kube:forward-open': {
      req: { id: string; target: KubeForwardTarget; pairs: KubeForwardPair[] };
      res: KubeActiveForward;
    };
    'kube:forward-close': { req: { id: string; forwardId: string }; res: void };
    /** The forwards listening for a cluster. Does not connect it. */
    'kube:forward-list': { req: { id: string }; res: KubeActiveForward[] };
    /** Open `http://127.0.0.1:<port>` of an active forward in the default browser. */
    'kube:forward-open-browser': {
      req: { id: string; forwardId: string; port: number };
      res: void;
    };
    'kube:forward-saved-list': { req: { id: string }; res: KubeSavedForward[] };
    'kube:forward-saved-save': {
      req: { id: string; forward: Omit<KubeSavedForward, 'id'> & { id?: string } };
      res: KubeSavedForward;
    };
    'kube:forward-saved-remove': { req: { id: string; forwardId: string }; res: void };
    'kube:watch-stop': { req: { id: string; watchId: string }; res: void };
    /** Whether the cluster answers now. Changes arrive on `kube:reachability`. */
    'kube:reachability-get': { req: { id: string }; res: KubeReachability };
    /** A window tells main whether it is showing this cluster, so the heartbeat runs only while someone looks. */
    'kube:visible': { req: { id: string; visible: boolean }; res: void };
    /** A pod's log. Its lines arrive on `kube:stream-event`. */
    'kube:logs-start': {
      req: { id: string; pod: KubePodRef; options: KubeLogOptions };
      res: { streamId: string };
    };
    /**
     * The logs of every pod a label selector matches, as one stream (at most 20 containers; a followed log picks up
     * pods that start later). Each line is prefixed with its pod. Arrives on `kube:stream-event`.
     */
    'kube:logs-selector-start': {
      req: {
        id: string;
        namespace: string;
        labelSelector: string;
        /** One container of every pod; absent for all of them. */
        container?: string;
        options: Omit<KubeLogOptions, 'container'>;
      };
      res: { streamId: string };
    };
    /**
     * A shell in a container, on a terminal. Refused by a read-only cluster, and, on a production cluster, unless
     * `confirm` is the cluster's name. Output arrives on `kube:stream-event`.
     */
    'kube:exec-start': {
      req: { id: string; pod: KubePodRef; options: KubeExecOptions; confirm?: string };
      res: { streamId: string };
    };
    /**
     * Change the cluster (apply an edited manifest, delete, scale, restart, cordon, drain). Refused by a read-only
     * cluster in the worker. A production cluster needs `confirm` === its name for anything but a dry run.
     */
    'kube:write': {
      /** `progressId`: a UUID the window listens on (`kube:stream-event`) for a change that reports progress. */
      req: {
        id: string;
        action: KubeWriteAction;
        confirm?: string;
        /** The typed name of the Secret (a change to one of its keys) or of the Helm release (a rollback). */
        confirmName?: string;
        progressId?: string;
      };
      res: KubeWriteResult;
    };
    'kube:stream-write': { req: { id: string; streamId: string; data: string }; res: void };
    'kube:stream-resize': {
      req: { id: string; streamId: string; cols: number; rows: number };
      res: void;
    };
    'kube:stream-stop': { req: { id: string; streamId: string }; res: void };
    /**
     * Read the names of what a cluster holds into the local search index (never synced; Secrets are not read).
     * Runs by itself after a cluster connects; this is the manual refresh.
     */
    'kube:index-run': { req: { id: string }; res: { count: number; indexedAt: number } };
    /** Find objects by name, kind or namespace across every saved cluster, connected or not. */
    'kube:index-search': { req: { query: string; limit?: number }; res: KubeIndexHit[] };
  }
}

declare module '@shared/types/ipc.events' {
  interface IpcEvents {
    'kube:stream-event': KubeStreamEvent;
    'kube:watch-batch': KubeWatchBatch;
    'kube:reachability': KubeReachability;
  }
}
