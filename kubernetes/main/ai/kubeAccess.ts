// ──────────────────────────────────────────────
// The assistant's view of one saved Kubernetes cluster.
//
// It talks to the cluster's kube-worker through `kubeSessions.request(...)`, the way the IPC handlers do.
// Reads, a few one-shot calls (logs, exec, kubectl) that collect a bounded answer instead of streaming it
// to a window, and writes that keep every rule the page's writes keep.
//
// No policy here. Whether a call may happen, and whether the user must approve it first, is decided by the
// caller (extensions/kubernetes/shared/kubePolicy.ts `assessKubeOperation`). This module refuses what is never allowed
// (Secret values, a change on a read-only cluster), insists on the typed names the cluster's rules want
// (`confirm-required` carries the text to type; it never types it), and bounds and masks what comes back.
// ──────────────────────────────────────────────

import { parseAllDocuments } from 'yaml';
import type {
  KubeAccessAnswer,
  KubeCell,
  KubeHelmRelease,
  KubeMetricsRow,
  KubeObjectRef,
  KubeResourceInfo,
  KubeStreamEvent,
  KubeTableResult,
  KubeWriteAction,
  KubeWriteResult
} from '@ext/kubernetes/shared/types';
import type { DbEnvironment } from '@shared/types/connection.types';
import {
  clampOr,
  redactSecrets,
  truncateUtf8,
  type CreateRemoteAccessResult,
  type RemoteAccessFailure
} from '@host/main/aiTools';
import { mentionsSecrets, objectPrintingFormat, usesRaw } from '@ext/kubernetes/shared/kubectlArgs';
import { isValidNamespace, isValidObjectName } from '@ext/kubernetes/shared/kubeNames';
import { KubeApiError } from '../client/errors';
import { isConnectivityFailure } from '../reachability';
import type { KubeSessionManager } from '../KubeSessionManager';
import { IN_PROCESS_OWNER } from '../inProcess';
import { checkKubectl, splitCommandLine } from '../kubectl';
import {
  checkExecCommand,
  checkLabelSelector,
  checkStreamInput,
  checkWrite,
  isDryRunWrite,
  nameConfirmationProblem,
  productionConfirmProblem,
  type ProductionAction
} from '../accessRules';
import {
  maskKubectlOutput,
  maskManifestForCard,
  maskManifestText,
  maskObjectText,
  maskPatchForCard
} from './kubeRedact';
import { collectOneShot, type OneShotEnd, type OneShotResult } from './oneShot';
import { errorMessage } from '@shared/utils/errors';

// ── limits ──

export const LIST_DEFAULT_LIMIT = 100;
export const LIST_MAX_LIMIT = 500;
/** Text of one object (`get`, `describe`), in bytes. */
export const GET_MAX_BYTES = 128 * 1024;
/** What a log, a command or kubectl keeps, per output. */
export const OUTPUT_MAX_BYTES = 64 * 1024;
export const LOGS_DEFAULT_TAIL = 200;
export const LOGS_MAX_TAIL = 5000;
export const LOGS_TIMEOUT_MS = 30_000;
export const EXEC_DEFAULT_TIMEOUT_MS = 30_000;
export const EXEC_MAX_TIMEOUT_MS = 120_000;
export const KUBECTL_TIMEOUT_MS = 60_000;
export const EVENTS_DEFAULT_LIMIT = 50;
export const METRICS_MAX_ROWS = 200;
export const HELM_MAX_RELEASES = 200;
const CELL_MAX_CHARS = 300;

// ── errors ──

export type KubeAccessErrorCode =
  | 'invalid'
  /** The cluster's read-only switch is on. */
  | 'read-only'
  /** The cluster's rules want a name typed first; `confirmWith` is the text. The caller asks the person. */
  | 'confirm-required'
  /** The person has to do something in Darang first (approve a credential plugin, turn on kubectl). */
  | 'needs-user'
  | 'not-found'
  | 'forbidden'
  | 'timeout'
  | 'unreachable'
  | 'cluster-error';

/** A call on the cluster failed; `code` says how, `message` is fit to show a person or a model. */
export class KubeAccessError extends Error {
  constructor(
    readonly code: KubeAccessErrorCode,
    message: string,
    readonly detail: { confirmWith?: string; candidates?: string[] } = {}
  ) {
    super(message);
    this.name = 'KubeAccessError';
  }
}

const WORKER_READ_ONLY = 'This cluster is read-only';

/** Any failure of the worker or of our own checks, as one of ours. */
export function toAccessError(err: unknown): KubeAccessError {
  if (err instanceof KubeAccessError) return err;
  const message = errorMessage(err);
  if (err instanceof KubeApiError) {
    if (err.status === 404) return new KubeAccessError('not-found', message);
    if (err.status === 401 || err.status === 403) return new KubeAccessError('forbidden', message);
    if (err.reason === 'ETIMEDOUT') return new KubeAccessError('timeout', message);
    if (isConnectivityFailure(err)) return new KubeAccessError('unreachable', message);
    // The worker's own wording is all that crosses (message only), so this is the one place text is read.
    if (err.status === undefined && message.startsWith(WORKER_READ_ONLY)) {
      return new KubeAccessError('read-only', message);
    }
  }
  return new KubeAccessError('cluster-error', message);
}

// ── results ──

export interface KubeResourceSummary {
  group: string;
  version: string;
  resource: string;
  kind: string;
  namespaced: boolean;
}

export interface KubeListItem {
  name: string;
  namespace?: string;
  /** One value per column, in the order of `columns`. */
  cells: KubeCell[];
}

export interface KubeListResult {
  resource: KubeResourceSummary;
  namespace?: string;
  columns: string[];
  items: KubeListItem[];
  /** More objects exist than `items` holds. Narrow with `namespace` or `labelSelector`, or raise `limit`. */
  truncated: boolean;
  remaining?: number;
}

export interface KubeObjectText {
  ref: KubeObjectRef;
  format: 'yaml' | 'json';
  text: string;
  truncated: boolean;
  /** Values masked on the way out (a Secret's, an env value that looked like a credential). */
  masked: number;
}

export interface KubeDescribeResult {
  object: KubeObjectText;
  events: KubeListResult | undefined;
  /** Why the events are missing (the account may not read them). */
  eventsError?: string;
}

export interface KubeLogsResult {
  namespace: string;
  pod: string;
  container: string;
  /** The pod's containers, when the caller did not choose one. */
  containers?: string[];
  text: string;
  lines: number;
  /** The log was longer than what is shown (cap or read limit): ask for fewer `tailLines`. */
  truncated: boolean;
  endedBy: OneShotEnd;
  /** Why the log stopped early, in the cluster's words. */
  error?: string;
}

export interface KubeExecResult {
  namespace: string;
  pod: string;
  container: string;
  command: string[];
  stdout: string;
  stderr: string;
  /** The command's exit code. Absent when it did not finish (timed out, aborted, connection lost). */
  exitCode?: number;
  endedBy: OneShotEnd;
  timedOut: boolean;
  truncated: { stdout: boolean; stderr: boolean };
  error?: string;
}

export interface KubectlResult {
  args: string[];
  /** stdout and stderr in the order they came. */
  output: string;
  exitCode?: number;
  endedBy: OneShotEnd;
  timedOut: boolean;
  truncated: boolean;
  error?: string;
}

export interface KubeMetricsResult {
  kind: 'pods' | 'nodes';
  available: boolean;
  reason?: string;
  rows: KubeMetricsRow[];
  total: number;
  truncated: boolean;
}

/** What a change is, in the terms the policy and an approval card need: said before anything happens. */
export interface KubeWriteDescription {
  /** The `op` the policy classifier (`assessKubeOperation`) knows it by. */
  op: KubeWriteAction['type'];
  dryRun: boolean;
  /** `deployment.apps payments/api`: what it acts on. */
  targets: string[];
  /** One line: what it does. Never carries a Secret's value. */
  summary: string;
  /** For apply and create: the exact manifest (Secrets masked, capped). */
  manifest?: string;
  /** For patch: the exact merge patch. */
  patch?: string;
  /** What must be typed, by the person, for the change to be accepted. */
  confirm: { clusterName?: string; typeName?: string };
  /** Why it will be refused whatever is typed. */
  refusal?: { code: 'read-only'; message: string };
}

export interface KubeWriteOutcome extends KubeWriteResult {
  dryRun: boolean;
  description: KubeWriteDescription;
}

export interface KubeAccess {
  readonly clusterId: string;
  readonly name: string;
  readonly environment?: DbEnvironment;
  readonly readOnly: boolean;
  namespaces(): Promise<string[]>;
  list(args: {
    kind: string;
    namespace?: string;
    labelSelector?: string;
    limit?: number;
  }): Promise<KubeListResult>;
  get(args: {
    kind: string;
    name: string;
    namespace?: string;
    format: 'yaml' | 'json';
  }): Promise<KubeObjectText>;
  /** The object as YAML and the events about it. */
  describe(args: { kind: string; name: string; namespace?: string }): Promise<KubeDescribeResult>;
  /** Events of a namespace (or the cluster), or of one object when `involved` is given. Newest last. */
  events(args: {
    namespace?: string;
    involved?: { kind?: string; name: string };
    limit?: number;
  }): Promise<KubeListResult>;
  logs(args: {
    namespace: string;
    pod: string;
    container?: string;
    tailLines?: number;
    sinceSeconds?: number;
    previous?: boolean;
    timestamps?: boolean;
    /** Mask credential-looking text (default). The data policy's `full` level may turn it off. */
    redact?: boolean;
    signal?: AbortSignal;
  }): Promise<KubeLogsResult>;
  metrics(args: { kind: 'pods' | 'nodes'; namespace?: string }): Promise<KubeMetricsResult>;
  /** May this account do this? `resource` is `pods`, `deployments.apps` or `pods/log`. */
  rbacCan(args: { verb: string; resource: string; namespace?: string }): Promise<KubeAccessAnswer>;
  helmReleases(namespace?: string): Promise<{ releases: KubeHelmRelease[]; truncated: boolean }>;
  /**
   * The reference of one object, from what a person or model says: `kind` as `pods`, `Deployment`, `deploy`.
   * Throws `not-found` (with the kinds the cluster serves) or `invalid`. For building a `KubeWriteAction`.
   */
  objectRef(args: { kind: string; name: string; namespace?: string }): Promise<KubeObjectRef>;
  /** Say what a change is, without doing it: for the policy and for an approval card. Throws on a malformed one. */
  describeWrite(action: KubeWriteAction, opts?: { dryRun?: boolean }): KubeWriteDescription;
  /**
   * Make a change, or ask what it would do (`dryRun`, for apply, create and helm-rollback). `confirm` is the cluster's
   * name and `confirmName` the Secret's or release's, as the person typed them: they are passed through, never made up.
   */
  write(
    action: KubeWriteAction,
    opts?: { dryRun?: boolean; confirm?: string; confirmName?: string }
  ): Promise<KubeWriteOutcome>;
  /** A command in a container: no terminal, no input, a deadline, bounded output. */
  exec(args: {
    namespace: string;
    pod: string;
    container?: string;
    /** An array runs as is. A string is split into words (quotes honoured) and never goes through a shell. */
    command: string[] | string;
    timeoutMs?: number;
    confirm?: string;
    redact?: boolean;
    signal?: AbortSignal;
  }): Promise<KubeExecResult>;
  /** The local kubectl against this cluster, filtered by `checkKubectl`. Output is masked. */
  kubectl(
    args: string[],
    opts?: { confirm?: string; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<KubectlResult>;
  /** Stop what is running and give the cluster back. Safe to call twice; later calls fail. */
  close(): void;
}

declare module '@host/main/ai' {
  interface RemoteAccessMap {
    kubernetes: KubeAccess;
  }
}

// ── seams ──

/** The part of the session manager the assistant uses. Never includes the Secret reveal. */
export type KubeSessionPort = Pick<
  KubeSessionManager,
  'request' | 'startStream' | 'stopStream' | 'write'
>;

/** A saved, opened cluster, and what is needed to run things on it. */
export interface KubeClusterHandle {
  sessions: KubeSessionPort;
  name: string;
  environment?: DbEnvironment;
  readOnly: boolean;
  /** The per-device switch of the local kubectl. */
  kubectlEnabled(): boolean;
  /** Run `kubectl <args>` here. Events go to `onEvent` (data, then one end). Throws a `KubeAccessError` if it cannot start. */
  startKubectl(
    args: string[],
    onEvent: (event: KubeStreamEvent) => void
  ): Promise<{ stop(): void }>;
  /** Give the cluster back. */
  release(): void;
}

export interface KubeAccessDeps {
  open(
    clusterId: string
  ): Promise<
    | { ok: true; cluster: KubeClusterHandle }
    | { ok: false; kind: RemoteAccessFailure; error: string }
  >;
}

// ── the implementation ──

function invalid(message: string): KubeAccessError {
  return new KubeAccessError('invalid', message);
}

/** A check from `accessRules` throws plain errors with a message for the person; here they are `invalid`. */
function checked<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    throw err instanceof KubeAccessError ? err : invalid(errorMessage(err));
  }
}

function summarise(info: KubeResourceInfo): KubeResourceSummary {
  return {
    group: info.group,
    version: info.version,
    resource: info.resource,
    kind: info.kind,
    namespaced: info.namespaced
  };
}

const cell = (value: KubeCell): KubeCell =>
  typeof value === 'string' ? truncateUtf8(redactSecrets(value), CELL_MAX_CHARS, 'start') : value;

/**
 * The resource a person or model means by `kind`: `pods`, `Pod`, `po`, `deployments.apps`. A core kind beats the
 * same name in another group (`events`), otherwise discovery's order decides.
 */
export function matchResource(
  resources: KubeResourceInfo[],
  input: string
): KubeResourceInfo | undefined {
  const wanted = input.trim().toLowerCase();
  if (!wanted) return undefined;
  const dot = wanted.indexOf('.');
  const [word, group] =
    dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot + 1)] : [wanted, undefined];
  const matches = resources.filter(
    r =>
      (group === undefined || r.group.toLowerCase() === group) &&
      (r.resource.toLowerCase() === word ||
        r.singular.toLowerCase() === word ||
        r.kind.toLowerCase() === word ||
        r.shortNames.some(s => s.toLowerCase() === word))
  );
  return matches.find(r => r.group === '') ?? matches[0];
}

function refOf(info: KubeResourceInfo, name: string, namespace?: string): KubeObjectRef {
  return {
    group: info.group,
    version: info.version,
    resource: info.resource,
    kind: info.kind,
    ...(info.namespaced && namespace ? { namespace } : {}),
    name
  };
}

function describeTarget(ref: KubeObjectRef): string {
  const kind = (ref.kind ?? ref.resource).toLowerCase();
  const group = ref.group ? `.${ref.group}` : '';
  return `${kind}${group} ${ref.namespace ? `${ref.namespace}/` : ''}${ref.name}`;
}

class ClusterAccess implements KubeAccess {
  readonly clusterId: string;
  readonly name: string;
  readonly environment?: DbEnvironment;
  readonly readOnly: boolean;
  private readonly sessions: KubeSessionPort;
  private discovery?: Promise<KubeResourceInfo[]>;
  private closed = false;
  private readonly lifetime = new AbortController();

  constructor(
    clusterId: string,
    private readonly cluster: KubeClusterHandle
  ) {
    this.clusterId = clusterId;
    this.name = cluster.name;
    this.environment = cluster.environment;
    this.readOnly = cluster.readOnly;
    this.sessions = cluster.sessions;
  }

  // ── plumbing ──

  private alive(): void {
    if (this.closed) throw invalid('This cluster access is closed.');
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    this.alive();
    try {
      return await run();
    } catch (err) {
      throw toAccessError(err);
    }
  }

  private resources(): Promise<KubeResourceInfo[]> {
    this.discovery ??= this.call(() => this.sessions.request(this.clusterId, 'discover', {}));
    // A failed discovery is not remembered.
    this.discovery.catch(() => (this.discovery = undefined));
    return this.discovery;
  }

  private async resource(kind: string): Promise<KubeResourceInfo> {
    if (typeof kind !== 'string' || !kind.trim())
      throw invalid('Say which kind of object (pods, deployments…).');
    const all = await this.resources();
    const found = matchResource(all, kind);
    if (!found) {
      throw new KubeAccessError(
        'not-found',
        `This cluster has no kind "${kind}". Names it does serve include: ${all
          .slice(0, 40)
          .map(r => r.resource)
          .join(', ')}.`,
        { candidates: all.map(r => r.resource) }
      );
    }
    return found;
  }

  private checkNamespace(namespace: string | undefined): void {
    if (namespace !== undefined && !isValidNamespace(namespace))
      throw invalid('That is not a namespace.');
  }

  private refFor(info: KubeResourceInfo, name: string, namespace?: string): KubeObjectRef {
    if (!isValidObjectName(name ?? '')) throw invalid('That is not an object name.');
    this.checkNamespace(namespace || undefined);
    if (info.namespaced && !namespace) {
      throw invalid(`${info.resource} are namespaced: say which namespace.`);
    }
    return refOf(info, name, namespace || undefined);
  }

  private toList(
    info: KubeResourceInfo,
    namespace: string | undefined,
    table: KubeTableResult,
    tail?: number
  ): KubeListResult {
    let items: KubeListItem[] = table.rows.map((row, i) => ({
      name: table.refs[i]?.name ?? '',
      ...(table.refs[i]?.namespace ? { namespace: table.refs[i].namespace } : {}),
      cells: row.map(cell)
    }));
    let truncated = !!table.continue || (table.remaining ?? 0) > 0;
    if (tail !== undefined && items.length > tail) {
      // Newest last: what is kept is the end.
      items = items.slice(items.length - tail);
      truncated = true;
    }
    return {
      resource: summarise(info),
      ...(namespace ? { namespace } : {}),
      columns: table.columns.map(c => c.name),
      items,
      truncated,
      ...(table.remaining ? { remaining: table.remaining } : {})
    };
  }

  async objectRef(args: {
    kind: string;
    name: string;
    namespace?: string;
  }): Promise<KubeObjectRef> {
    const info = await this.resource(args.kind);
    return this.refFor(info, args.name, args.namespace);
  }

  // ── reads ──

  async namespaces(): Promise<string[]> {
    const names = await this.call(() => this.sessions.request(this.clusterId, 'namespaces'));
    return [...names].sort().slice(0, LIST_MAX_LIMIT);
  }

  async list(args: {
    kind: string;
    namespace?: string;
    labelSelector?: string;
    limit?: number;
  }): Promise<KubeListResult> {
    const info = await this.resource(args.kind);
    this.checkNamespace(args.namespace);
    checked(() => checkLabelSelector(args.labelSelector));
    const limit = clampOr(args.limit, LIST_DEFAULT_LIMIT, 1, LIST_MAX_LIMIT);
    const namespace = info.namespaced ? args.namespace : undefined;
    const table = await this.call(() =>
      this.sessions.request(this.clusterId, 'list', {
        key: { group: info.group, version: info.version, resource: info.resource },
        // Never `withObjects`: a table row is enough, and an object is read with `get`.
        options: { namespace, limit, labelSelector: args.labelSelector }
      })
    );
    return this.toList(info, namespace, table);
  }

  async get(args: {
    kind: string;
    name: string;
    namespace?: string;
    format: 'yaml' | 'json';
  }): Promise<KubeObjectText> {
    const info = await this.resource(args.kind);
    const ref = this.refFor(info, args.name, args.namespace);
    const format = args.format === 'json' ? 'json' : 'yaml';
    // The worker prints the object with a Secret's values already masked; this masks again, and the rest.
    const text = await this.call(() =>
      this.sessions.request(this.clusterId, 'object', { ref, format })
    );
    const { text: masked, masked: count } = maskObjectText(text, format);
    const cut = truncateUtf8(masked, GET_MAX_BYTES, 'start');
    return { ref, format, text: cut, truncated: cut.length < masked.length, masked: count };
  }

  async describe(args: {
    kind: string;
    name: string;
    namespace?: string;
  }): Promise<KubeDescribeResult> {
    const object = await this.get({ ...args, format: 'yaml' });
    try {
      const table = await this.call(() =>
        this.sessions.request(this.clusterId, 'events', { ref: object.ref })
      );
      const info = await this.resource('events');
      return {
        object,
        events: this.toList(info, object.ref.namespace, table, EVENTS_DEFAULT_LIMIT)
      };
    } catch (err) {
      return { object, events: undefined, eventsError: toAccessError(err).message };
    }
  }

  async events(args: {
    namespace?: string;
    involved?: { kind?: string; name: string };
    limit?: number;
  }): Promise<KubeListResult> {
    this.checkNamespace(args.namespace);
    const limit = clampOr(args.limit, EVENTS_DEFAULT_LIMIT, 1, LIST_MAX_LIMIT);
    const info = await this.resource('events');
    if (args.involved) {
      if (!isValidObjectName(args.involved.name ?? ''))
        throw invalid('That is not an object name.');
      let kind: string | undefined;
      if (args.involved.kind) kind = (await this.resource(args.involved.kind)).kind;
      const ref: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'events',
        ...(kind ? { kind } : {}),
        ...(args.namespace ? { namespace: args.namespace } : {}),
        name: args.involved.name
      };
      const table = await this.call(() => this.sessions.request(this.clusterId, 'events', { ref }));
      return this.toList(info, args.namespace, table, limit);
    }
    const table = await this.call(() =>
      this.sessions.request(this.clusterId, 'list', {
        key: { group: info.group, version: info.version, resource: info.resource },
        options: { namespace: args.namespace, limit: LIST_MAX_LIMIT }
      })
    );
    return this.toList(info, args.namespace, table, limit);
  }

  async metrics(args: { kind: 'pods' | 'nodes'; namespace?: string }): Promise<KubeMetricsResult> {
    if (args.kind !== 'pods' && args.kind !== 'nodes')
      throw invalid('Metrics are for pods or nodes.');
    this.checkNamespace(args.namespace);
    const result = await this.call(() =>
      this.sessions.request(this.clusterId, 'metrics', {
        kind: args.kind,
        namespace: args.kind === 'pods' ? args.namespace || undefined : undefined
      })
    );
    const rows = [...result.rows]
      .sort((a, b) => b.cpuMilli - a.cpuMilli)
      .slice(0, METRICS_MAX_ROWS);
    return {
      kind: result.kind,
      available: result.available,
      ...(result.reason ? { reason: result.reason } : {}),
      rows,
      total: result.rows.length,
      truncated: result.rows.length > rows.length
    };
  }

  async rbacCan(args: {
    verb: string;
    resource: string;
    namespace?: string;
  }): Promise<KubeAccessAnswer> {
    if (!/^[a-z*]{1,30}$/.test(args.verb ?? ''))
      throw invalid('That is not a verb (get, list, delete…).');
    this.checkNamespace(args.namespace);
    const [name, subresource] = (args.resource ?? '').split('/');
    if (!name) throw invalid('Say which resource.');
    const dot = name.indexOf('.');
    let group: string;
    let resource: string;
    if (dot > 0) {
      resource = name.slice(0, dot);
      group = name.slice(dot + 1);
    } else {
      resource = name;
      const info = matchResource(await this.resources(), name);
      group = info?.group ?? '';
      resource = info?.resource ?? name;
    }
    return this.call(() =>
      this.sessions.request(this.clusterId, 'rbac-can', {
        check: {
          verb: args.verb,
          group,
          resource,
          ...(subresource ? { subresource } : {}),
          ...(args.namespace ? { namespace: args.namespace } : {})
        }
      })
    );
  }

  async helmReleases(namespace?: string) {
    this.checkNamespace(namespace || undefined);
    const releases = await this.call(() =>
      this.sessions.request(this.clusterId, 'helm-releases', { namespace: namespace || undefined })
    );
    return {
      releases: releases.slice(0, HELM_MAX_RELEASES),
      truncated: releases.length > HELM_MAX_RELEASES
    };
  }

  // ── logs, exec, kubectl (one-shot) ──

  /** The container to read: the one asked for, else the pod's default, else its first. */
  private async containerOf(
    namespace: string,
    pod: string,
    container: string | undefined
  ): Promise<{ container: string; containers?: string[] }> {
    if (container) return { container };
    const info = await this.resource('pods');
    const ref = this.refFor(info, pod, namespace);
    const text = await this.call(() =>
      this.sessions.request(this.clusterId, 'object', { ref, format: 'json' })
    );
    let names: string[] = [];
    let preferred: string | undefined;
    try {
      const parsed = JSON.parse(text) as {
        metadata?: { annotations?: Record<string, string> };
        spec?: { containers?: Array<{ name?: string }> };
      };
      names = (parsed.spec?.containers ?? []).map(c => c.name ?? '').filter(Boolean);
      preferred = parsed.metadata?.annotations?.['kubectl.kubernetes.io/default-container'];
    } catch {
      // handled below
    }
    if (names.length === 0)
      throw new KubeAccessError('not-found', `Pod ${namespace}/${pod} lists no containers.`);
    return {
      container: preferred && names.includes(preferred) ? preferred : names[0],
      containers: names
    };
  }

  private oneShot(
    spec: Parameters<KubeSessionPort['startStream']>[2],
    options: { keep: 'head' | 'tail'; timeoutMs: number; signal?: AbortSignal }
  ): Promise<OneShotResult> {
    return this.call(() =>
      collectOneShot(
        async onEvent => {
          const streamId = await this.sessions.startStream(
            this.clusterId,
            IN_PROCESS_OWNER,
            spec,
            onEvent
          );
          return {
            stop: () => this.sessions.stopStream(this.clusterId, IN_PROCESS_OWNER, streamId)
          };
        },
        {
          maxBytes: OUTPUT_MAX_BYTES,
          keep: options.keep,
          timeoutMs: options.timeoutMs,
          signal: anySignal(options.signal, this.lifetime.signal)
        }
      )
    );
  }

  async logs(args: Parameters<KubeAccess['logs']>[0]): Promise<KubeLogsResult> {
    this.alive();
    const { namespace, pod } = args;
    const { container, containers } = await this.containerOf(namespace, pod, args.container);
    checked(() => checkStreamInput({ namespace, name: pod }, container));
    const tailLines = clampOr(args.tailLines, LOGS_DEFAULT_TAIL, 1, LOGS_MAX_TAIL);
    const sinceSeconds =
      args.sinceSeconds && args.sinceSeconds > 0 ? Math.floor(args.sinceSeconds) : undefined;
    const result = await this.oneShot(
      {
        type: 'logs',
        pod: { namespace, name: pod },
        options: {
          container,
          follow: false,
          previous: !!args.previous,
          timestamps: !!args.timestamps,
          tailLines,
          ...(sinceSeconds ? { sinceSeconds } : {})
        }
      },
      { keep: 'tail', timeoutMs: LOGS_TIMEOUT_MS, signal: args.signal }
    );
    const text = args.redact === false ? result.stdout : redactSecrets(result.stdout);
    return {
      namespace,
      pod,
      container,
      ...(containers ? { containers } : {}),
      text,
      lines: text === '' ? 0 : text.replace(/\n$/, '').split('\n').length,
      truncated: result.truncated.stdout,
      endedBy: result.endedBy,
      ...(result.error ? { error: result.error } : {})
    };
  }

  /** The rule shared by every way into a container or a local credential: a production cluster's name is typed. */
  private requireProductionName(what: ProductionAction, confirm: string | undefined): void {
    const problem = productionConfirmProblem(what, {
      environment: this.environment,
      confirm,
      clusterName: this.name
    });
    if (problem) throw new KubeAccessError('confirm-required', problem, { confirmWith: this.name });
  }

  private requireWritable(): void {
    if (this.readOnly) {
      throw new KubeAccessError(
        'read-only',
        `${WORKER_READ_ONLY}, so nothing can be changed or run in a container. Turn read-only off in its connection settings.`
      );
    }
  }

  async exec(args: Parameters<KubeAccess['exec']>[0]): Promise<KubeExecResult> {
    this.alive();
    const { namespace, pod } = args;
    const command =
      typeof args.command === 'string' ? splitCommandLine(args.command) : [...args.command];
    checked(() => checkExecCommand(command));
    // Facts that cannot change come before the things the person can do about them.
    this.requireWritable();
    this.requireProductionName('run a command', args.confirm);
    const { container } = await this.containerOf(namespace, pod, args.container);
    checked(() => checkStreamInput({ namespace, name: pod }, container));
    const timeoutMs = clampOr(args.timeoutMs, EXEC_DEFAULT_TIMEOUT_MS, 1000, EXEC_MAX_TIMEOUT_MS);
    const result = await this.oneShot(
      {
        type: 'exec',
        pod: { namespace, name: pod },
        options: { container, command, cols: 80, rows: 24, tty: false }
      },
      { keep: 'head', timeoutMs, signal: args.signal }
    );
    const mask = (text: string) => (args.redact === false ? text : redactSecrets(text));
    return {
      namespace,
      pod,
      container,
      command,
      stdout: mask(result.stdout),
      stderr: mask(result.stderr),
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      endedBy: result.endedBy,
      timedOut: result.endedBy === 'timeout',
      truncated: result.truncated,
      ...(result.error ? { error: result.error } : {})
    };
  }

  async kubectl(
    args: string[],
    opts: { confirm?: string; timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<KubectlResult> {
    this.alive();
    if (!Array.isArray(args) || args.some(a => typeof a !== 'string') || args.length > 64) {
      throw invalid('That is not a kubectl command.');
    }
    // The same filter as the kubectl tab; the read-only verdict is told apart so a caller can word it.
    const list = checked(() => checkKubectl(args, { readOnly: false }));
    if (this.readOnly) {
      try {
        checkKubectl(list, { readOnly: true });
      } catch (err) {
        throw new KubeAccessError('read-only', errorMessage(err));
      }
    }
    if (touchesSecrets(list)) {
      throw invalid(
        'kubectl on Secrets is not available to the assistant: its output would carry the values. List Secret names with kube_get instead.'
      );
    }
    const format = objectPrintingFormat(list);
    if (format) {
      throw invalid(
        `kubectl output "${format}" prints whole objects and is not available to the assistant. Use kube_get (it masks Secret values and credentials), or ask for a table with -o wide or -o name.`
      );
    }
    if (!this.cluster.kubectlEnabled()) {
      throw new KubeAccessError(
        'needs-user',
        'The local kubectl is off for this cluster on this device. Turn it on in the cluster’s kubectl tab first.'
      );
    }
    this.requireProductionName('run kubectl', opts.confirm);
    const timeoutMs = clampOr(opts.timeoutMs, KUBECTL_TIMEOUT_MS, 1000, EXEC_MAX_TIMEOUT_MS);
    const result = await this.call(() =>
      collectOneShot(onEvent => this.cluster.startKubectl(list, onEvent), {
        maxBytes: OUTPUT_MAX_BYTES,
        keep: 'head',
        timeoutMs,
        signal: anySignal(opts.signal, this.lifetime.signal)
      })
    );
    return {
      args: list,
      output: maskKubectlOutput([result.stdout, result.stderr].filter(Boolean).join('\n')),
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      endedBy: result.endedBy,
      timedOut: result.endedBy === 'timeout',
      truncated: result.truncated.stdout,
      ...(result.error ? { error: result.error } : {})
    };
  }

  // ── writes ──

  /** The action as it will be sent: `dryRun` from the options wins where the action has one. */
  private withDryRun(action: KubeWriteAction, dryRun: boolean | undefined): KubeWriteAction {
    if (dryRun === undefined) return action;
    if (action.type === 'apply' || action.type === 'create' || action.type === 'helm-rollback') {
      return { ...action, dryRun };
    }
    if (dryRun) {
      throw invalid(
        `A dry run is only available for apply, create and helm-rollback; "${action.type}" has no preview.`
      );
    }
    return action;
  }

  describeWrite(action: KubeWriteAction, opts: { dryRun?: boolean } = {}): KubeWriteDescription {
    checked(() => checkWrite(action));
    const effective = this.withDryRun(action, opts.dryRun);
    const dryRun = isDryRunWrite(effective);
    const confirm: KubeWriteDescription['confirm'] = {};
    if (!dryRun && this.environment === 'production') confirm.clusterName = this.name;
    if (effective.type === 'secret-set' || effective.type === 'secret-delete-key') {
      confirm.typeName = effective.ref.name;
    } else if (effective.type === 'helm-rollback' && !effective.dryRun) {
      confirm.typeName = effective.release;
    }

    const base = { op: effective.type, dryRun, confirm } as const;
    const refusal = this.readOnly
      ? { code: 'read-only' as const, message: `${WORKER_READ_ONLY}, so nothing can be changed.` }
      : undefined;
    const withRefusal = <T extends object>(description: T) => ({
      ...description,
      ...(refusal ? { refusal } : {})
    });

    switch (effective.type) {
      case 'apply':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `${dryRun ? 'Preview applying' : 'Apply'} an edited manifest to ${describeTarget(effective.ref)}`,
          manifest: cap(maskManifestForCard(effective.yaml))
        });
      case 'create':
        return withRefusal({
          ...base,
          targets: manifestTargets(effective.yaml, effective.namespace),
          summary: `${dryRun ? 'Preview creating' : 'Create'} objects from a manifest`,
          manifest: cap(maskManifestForCard(effective.yaml))
        });
      case 'patch':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `Patch ${describeTarget(effective.ref)}`,
          patch: cap(
            JSON.stringify(maskPatchForCard(effective.patch, effective.ref.kind ?? ''), null, 2)
          )
        });
      case 'delete':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `Delete ${describeTarget(effective.ref)}`
        });
      case 'scale':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `Scale ${describeTarget(effective.ref)} to ${effective.replicas} replicas`
        });
      case 'restart':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `Restart ${describeTarget(effective.ref)} (a new rollout)`
        });
      case 'cordon':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `${effective.unschedulable ? 'Cordon' : 'Uncordon'} ${describeTarget(effective.ref)}`
        });
      case 'drain':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `Drain ${describeTarget(effective.ref)}: cordon it and evict its pods`
        });
      case 'secret-set':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          // The value is never repeated, only its size.
          summary: `Set key "${effective.key}" of ${describeTarget(effective.ref)} (${Buffer.byteLength(effective.value, 'utf8')} bytes)`
        });
      case 'secret-delete-key':
        return withRefusal({
          ...base,
          targets: [describeTarget(effective.ref)],
          summary: `Remove key "${effective.key}" from ${describeTarget(effective.ref)}`
        });
      case 'helm-rollback':
        return withRefusal({
          ...base,
          targets: [`helm release ${effective.namespace}/${effective.release}`],
          summary: `${dryRun ? 'Preview rolling' : 'Roll'} release ${effective.namespace}/${effective.release} back to revision ${effective.revision}`
        });
    }
  }

  async write(
    action: KubeWriteAction,
    opts: { dryRun?: boolean; confirm?: string; confirmName?: string } = {}
  ): Promise<KubeWriteOutcome> {
    this.alive();
    const description = this.describeWrite(action, { dryRun: opts.dryRun });
    const effective = this.withDryRun(action, opts.dryRun);
    // The worker refuses every change, a preview included, on a read-only cluster; say so before asking anyone to type.
    if (description.refusal) {
      throw new KubeAccessError(description.refusal.code, description.refusal.message);
    }
    const nameProblem = nameConfirmationProblem(effective, opts.confirmName);
    if (nameProblem) {
      throw new KubeAccessError('confirm-required', nameProblem, {
        confirmWith: description.confirm.typeName
      });
    }
    if (!description.dryRun) this.requireProductionName('confirm the change', opts.confirm);
    // Not `request(…, 'write')`: the manager gives a drain that waits the time it asked for.
    const result = await this.call(() =>
      this.sessions.write(this.clusterId, IN_PROCESS_OWNER, effective)
    );
    return {
      ...result,
      ...(result.yaml ? { yaml: cap(maskManifestText(result.yaml).text) } : {}),
      dryRun: description.dryRun,
      description
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // Ends every one-shot still running, which stops its stream.
    this.lifetime.abort();
    try {
      this.cluster.release();
    } catch {
      // nothing to give back
    }
  }
}

const cap = (text: string): string => truncateUtf8(text, GET_MAX_BYTES, 'start');

/**
 * Whether the line names Secrets anywhere (`secret`, `Secrets/x`, `cm,secret`, `--selector=app=secrets`, a
 * flag's value), in any case, or goes straight to an API path with `--raw`. Any word with `secret` in it
 * counts: a false alarm sends the model to kube_get, a miss prints Secret values.
 */
function touchesSecrets(args: string[]): boolean {
  return mentionsSecrets(args) || usesRaw(args);
}

/** The documents of a manifest as plain objects, or undefined when it does not parse. */
function manifestObjects(yamlText: string): Array<Record<string, unknown>> | undefined {
  try {
    const docs = parseAllDocuments(yamlText);
    if (docs.some(doc => doc.errors.length > 0)) return undefined;
    return docs
      .map(doc => doc.toJS() as unknown)
      .filter(
        (d): d is Record<string, unknown> => !!d && typeof d === 'object' && !Array.isArray(d)
      );
  } catch {
    return undefined;
  }
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * The targets of a manifest of one or more documents: `kind namespace/name`. Parsed as YAML (any indentation,
 * flow style, several documents); text that does not parse falls back to a lenient line search so the card
 * and the audit still say something.
 */
function manifestTargets(yamlText: string, defaultNamespace?: string): string[] {
  const targets: string[] = [];
  const objects = manifestObjects(yamlText);
  if (objects) {
    for (const doc of objects) {
      const meta = (doc.metadata ?? {}) as Record<string, unknown>;
      const kind = text(doc.kind);
      const name = text(meta.name);
      const ns = text(meta.namespace) ?? defaultNamespace;
      if (kind && name) targets.push(`${kind.toLowerCase()} ${ns ? `${ns}/` : ''}${name}`);
    }
    return targets.slice(0, 50);
  }
  for (const chunk of yamlText.split(/^---\s*$/m)) {
    const kind = /^\s*kind:\s*(\S+)/m.exec(chunk)?.[1];
    const name = /^\s+name:\s*(\S+)/m.exec(chunk)?.[1];
    const ns = /^\s+namespace:\s*(\S+)/m.exec(chunk)?.[1] ?? defaultNamespace;
    if (kind && name) targets.push(`${kind.toLowerCase()} ${ns ? `${ns}/` : ''}${name}`);
  }
  return targets.slice(0, 50);
}

/**
 * Whether a manifest contains a Secret. A manifest that does not parse counts if it says `kind: Secret`
 * anywhere (fail closed): the assistant never writes Secrets, the card cannot show their values.
 */
export function manifestHasSecret(yamlText: string): boolean {
  const objects = manifestObjects(yamlText);
  if (objects?.some(doc => text(doc.kind)?.toLowerCase() === 'secret')) return true;
  return !objects && /^\s*["']?kind["']?\s*:\s*["']?secret\b/im.test(yamlText);
}

/** A signal that fires when either does. */
function anySignal(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
  if (!a) return b;
  return AbortSignal.any([a, b]);
}

// ── opening ──

// The real main-process pieces are imported on first use: they pull in Electron, which a unit test (and any
// module that only wants the types) must not load.
const defaultDeps: KubeAccessDeps = {
  async open(clusterId) {
    return (await import('./kubeAccessDeps')).openSavedCluster(clusterId);
  }
};

/**
 * Open a saved cluster for the assistant. Honours the credential-plugin approval (`needs-user`), a locked
 * connection (`locked`) and a cluster that does not answer (`unreachable`). The cluster is shared with the
 * app: closing the access gives it back, and the app's own idle sweep still ends a worker nobody uses.
 */
export async function createKubeAccess(
  clusterId: string,
  deps: KubeAccessDeps = defaultDeps
): Promise<CreateRemoteAccessResult<KubeAccess>> {
  const opened = await deps.open(clusterId);
  if (!opened.ok) return opened;
  return { ok: true, access: new ClusterAccess(clusterId, opened.cluster) };
}
