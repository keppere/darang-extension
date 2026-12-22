import { KubeConfig } from '@kubernetes/client-node';
import { parse, stringify } from 'yaml';
import type {
  KubeHelmRelease,
  KubeHelmReleaseDetail,
  KubeMetrics,
  KubePromRangeRequest,
  KubePromRangeResult,
  KubePromTestRequest,
  KubePromTestResult,
  KubeForwardPair,
  KubeForwardTarget,
  KubeAccessAnswer,
  KubeAccessCheck,
  KubeRbacRules,
  KubeRbacWhoCan,
  KubeConnectResult,
  KubeConnectStep,
  KubeIndexEntry,
  KubeObjectRef,
  KubeResourceInfo,
  KubeTableResult,
  KubeTunnelTarget,
  KubeWatchEvent,
  KubeWriteAction,
  KubeWriteResult
} from '@ext/kubernetes/shared/types';
import { KubeApiError } from './errors';
import { KubeHttp, type KubeRequest } from './http';
import { runExecPlugin, type ExecStanza, type PluginRunner } from './execCredential';
import { resourcePath } from './paths';
import { performWrite, type WriteContext } from './writes';
import { canI, rulesReview, whoCan } from './rbac';
import { readMetrics } from './metrics';
import { queryPromRange, testPrometheus, type DiscoveredPromService } from './prometheus';
import { getRelease, listReleases } from './helm';
import { openLocalForward, type OpenedForward } from './forward';
import { startMergedLogs, type MergedLogSpec, type MergedLogTiming } from './logsMerged';
import { openKubeTunnel, type KubeTunnel } from './tunnel';
import { secretValue, stripSecret, toDisplayObject } from './redact';
import { refOf, TABLE_ACCEPT, tableRows, toCell, toTableResult } from './table';
import {
  startExec,
  startLogs,
  type ExecOptions,
  type LogOptions,
  type PodRef,
  type StreamHandle,
  type StreamSignal
} from './streams';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';
import { sleep } from '@shared/utils/async';

type Obj = Record<string, unknown>;
/** Identifies a resource without needing the whole discovery record. */
export type KubeResourceKey = Pick<KubeResourceInfo, 'group' | 'version' | 'resource'>;

export interface KubeClientOptions {
  /** A standalone one-context kubeconfig (the sealed copy, or the linked file's context). */
  kubeconfig: string;
  /** Runs an approved credential plugin. Main has already checked the user trusts it. */
  runPlugin?: PluginRunner;
  now?: () => number;
  /** Clock and pacing of a change that waits (a drain); tests make it instant. */
  timing?: Pick<WriteContext, 'sleep' | 'now' | 'pollMs' | 'retryMs'>;
  /** How merged logs hold and poll; tests shorten it. */
  logTiming?: MergedLogTiming;
  /** Waits before each retry of an API group whose discovery failed for a reason that may pass; tests make it instant. */
  discoveryRetryMs?: number[];
}

/** How long a discovery that is missing a group is believed before the next read asks again. */
const PARTIAL_DISCOVERY_TTL_MS = 30_000;
const DEFAULT_DISCOVERY_RETRY_MS = [400, 1500];

/** A failure that may pass: no answer at all, a timeout, or a gateway that gave up. Not 403, 404 or a down aggregated API (503). */
function mayPass(error: unknown): boolean {
  if (!(error instanceof KubeApiError)) return true;
  return (
    error.status === undefined ||
    error.status === 429 ||
    error.status === 502 ||
    error.status === 504
  );
}

export interface ListOptions {
  namespace?: string;
  limit?: number;
  continue?: string;
  fieldSelector?: string;
  labelSelector?: string;
  withObjects?: boolean;
}

/** What a watch tells its owner. Batching and ids are the owner's business. */
export type WatchSignal =
  | { kind: 'events'; events: KubeWatchEvent[] }
  | { kind: 'resync'; reason: string }
  | { kind: 'ended'; reason: string };

export interface WatchHandle {
  stop(): void;
}

const DEFAULT_PAGE = 500;
const DISCOVERY_CONCURRENCY = 8;
/** Renew a credential this long before it lapses. */
const CREDENTIAL_SKEW_MS = 60_000;
const WATCH_BATCH_MS = 150;
const WATCH_BATCH_MAX = 200;
const WATCH_TIMEOUT_SECONDS = 300;

/** The search index asks only for names, in pages, and gives up on a kind that keeps going. */
const METADATA_ACCEPT = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';
const INDEX_PAGE = 500;
const INDEX_MAX_PER_KIND = 2000;
const INDEX_MAX_TOTAL = 50_000;
const INDEX_CONCURRENCY = 4;
/** Aggregated metrics APIs list live measurements, not objects people look for by name. */
const INDEX_SKIPPED_GROUPS = new Set([
  'metrics.k8s.io',
  'custom.metrics.k8s.io',
  'external.metrics.k8s.io'
]);

/**
 * What the search index leaves out. Secrets: their names are not for a search box (and their values are never
 * read at all). Events: there are thousands, they come and go, and the cluster's own pages show them.
 */
function isIndexed(info: KubeResourceInfo): boolean {
  if (!info.verbs.includes('list') || INDEX_SKIPPED_GROUPS.has(info.group)) return false;
  if (info.resource === 'secrets' && info.group === '') return false;
  if (info.resource === 'events') return false;
  return true;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * One cluster, as the kube-worker holds it: discovery, lists as the server prints them, objects (with
 * Secrets masked), and live watches. It knows nothing of Electron, so it runs against a fake API server
 * in tests exactly as it runs in the worker.
 */
export class KubeClient {
  private readonly http: KubeHttp;
  private readonly runPlugin: PluginRunner;
  private readonly now: () => number;
  private cached?: KubeConfig;
  private credentialExpiry?: number;
  private refreshing?: Promise<KubeConfig>;
  private resources?: KubeResourceInfo[];
  /** When `resources` was read with a group missing, so a later read asks again after a while. */
  private partialSince?: number;
  private discovering?: Promise<KubeResourceInfo[]>;
  private readonly watches = new Set<WatchHandle>();
  private readonly promServices = new Map<string, DiscoveredPromService>();

  constructor(private readonly options: KubeClientOptions) {
    this.runPlugin = options.runPlugin ?? runExecPlugin;
    this.now = options.now ?? Date.now;
    this.http = new KubeHttp(() => this.kubeConfig());
  }

  // ── Credentials ───────────────────────────

  /**
   * The kubeconfig client-node loads. A credential plugin is run by us and its answer written in as a
   * token or certificate, and the `exec` stanza is removed: client-node never gets the chance to spawn
   * a command we have not been told is trusted.
   */
  private kubeConfig(): Promise<KubeConfig> {
    if (
      this.cached &&
      (!this.credentialExpiry || this.now() < this.credentialExpiry - CREDENTIAL_SKEW_MS)
    ) {
      return Promise.resolve(this.cached);
    }
    this.refreshing ??= this.buildConfig().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async buildConfig(): Promise<KubeConfig> {
    const doc = parse(this.options.kubeconfig) as Obj;
    const users = Array.isArray(doc.users) ? (doc.users as Obj[]) : [];
    const user = isRecord(users[0]?.user) ? (users[0].user as Obj) : undefined;
    let expiry: number | undefined;

    if (user && isRecord(user.exec)) {
      const stanza = user.exec as unknown as ExecStanza;
      const clusters = Array.isArray(doc.clusters) ? (doc.clusters as Obj[]) : [];
      const cluster = isRecord(clusters[0]?.cluster) ? (clusters[0].cluster as Obj) : {};
      const credential = await this.runPlugin(stanza, String(cluster.server ?? ''));
      delete user.exec;
      if (credential.token) user.token = credential.token;
      if (credential.clientCertificateData && credential.clientKeyData) {
        user['client-certificate-data'] = Buffer.from(credential.clientCertificateData).toString(
          'base64'
        );
        user['client-key-data'] = Buffer.from(credential.clientKeyData).toString('base64');
      }
      expiry = credential.expiresAt;
    }

    const kc = new KubeConfig();
    kc.loadFromString(stringify(doc));
    this.cached = kc;
    this.credentialExpiry = expiry;
    return kc;
  }

  // ── Connecting ────────────────────────────

  /** Reach the cluster step by step, for the staged test. Never throws: a failure is a step. */
  async connect(): Promise<KubeConnectResult> {
    const steps: KubeConnectStep[] = [];
    const result: KubeConnectResult = { ok: false, steps };
    const fail = (step: KubeConnectStep) => {
      steps.push(step);
      return result;
    };

    let doc: Obj;
    try {
      doc = parse(this.options.kubeconfig) as Obj;
      steps.push({ id: 'config', label: 'Kubeconfig read', state: 'ok' });
    } catch (err) {
      return fail({
        id: 'config',
        label: 'Kubeconfig read',
        state: 'error',
        detail: String(errorMessage(err))
      });
    }

    const users = Array.isArray(doc.users) ? (doc.users as Obj[]) : [];
    const hasPlugin = isRecord((users[0]?.user as Obj | undefined)?.exec);
    try {
      await this.kubeConfig();
      steps.push(
        hasPlugin
          ? { id: 'plugin', label: 'Credential plugin ran', state: 'ok' }
          : {
              id: 'plugin',
              label: 'Credential plugin',
              state: 'skipped',
              detail: 'This cluster does not use one.'
            }
      );
    } catch (err) {
      return fail({
        id: 'plugin',
        label: 'Credential plugin ran',
        state: 'error',
        detail: errorMessage(err)
      });
    }

    try {
      const version = await this.http.json<{ gitVersion?: string }>({
        path: '/version',
        timeoutMs: 15_000
      });
      result.serverVersion = version.gitVersion;
      steps.push({
        id: 'api',
        label: 'API server reached',
        state: 'ok',
        detail: version.gitVersion
      });
    } catch (err) {
      return fail({
        id: 'api',
        label: 'API server reached',
        state: 'error',
        detail: errorMessage(err)
      });
    }

    try {
      const review = await this.http.json<{ status?: { userInfo?: { username?: string } } }>({
        method: 'POST',
        path: '/apis/authentication.k8s.io/v1/selfsubjectreviews',
        body: { apiVersion: 'authentication.k8s.io/v1', kind: 'SelfSubjectReview' },
        timeoutMs: 15_000
      });
      const username = review.status?.userInfo?.username;
      result.identity = username;
      steps.push({ id: 'identity', label: 'Signed in', state: 'ok', detail: username });
    } catch (err) {
      // An older cluster, or one that does not let an account ask who it is: not a failed connection.
      const status = (err as KubeApiError).status;
      if (status === 401) {
        return fail({
          id: 'identity',
          label: 'Signed in',
          state: 'error',
          detail: errorMessage(err)
        });
      }
      steps.push({
        id: 'identity',
        label: 'Signed in',
        state: 'warn',
        detail: 'This cluster does not say who you are.'
      });
    }

    try {
      const allowed = await this.canI('list', 'namespaces');
      result.canListNamespaces = allowed;
      steps.push(
        allowed
          ? { id: 'permissions', label: 'Can list namespaces', state: 'ok' }
          : {
              id: 'permissions',
              label: 'Limited access',
              state: 'warn',
              detail: 'This account cannot list namespaces, so it opens on its default one.'
            }
      );
    } catch {
      steps.push({
        id: 'permissions',
        label: 'Permissions',
        state: 'skipped',
        detail: 'Could not ask what this account may do.'
      });
    }

    result.ok = true;
    return result;
  }

  /**
   * Probe whether the cluster API server answers. Returns void on any HTTP answer
   * (including 401, 403: the cluster is reachable). Throws a KubeApiError on a connectivity failure.
   * Uses its own AbortSignal timeout so a paused cluster does not hang.
   */
  async ping(timeoutMs = 10_000): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.http.open({
        method: 'GET',
        path: '/version',
        signal: controller.signal,
        timeoutMs
      });
      res.resume();
      const status = res.statusCode ?? 0;
      if (status === 502 || status === 503 || status === 504) {
        throw new KubeApiError(`The cluster API answered with status ${status}.`, status);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        throw new KubeApiError('The cluster did not answer in time.', undefined, 'ETIMEDOUT');
      }
      if (err instanceof KubeApiError) {
        if (
          err.status === 502 ||
          err.status === 503 ||
          err.status === 504 ||
          (err.reason && !err.status)
        ) {
          throw err;
        }
        return;
      }
      const code = (err as { code?: string })?.code;
      if (code) {
        throw new KubeApiError(errorMessage(err), undefined, code);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private async canI(verb: string, resource: string, namespace?: string): Promise<boolean> {
    const review = await this.http.json<{ status?: { allowed?: boolean } }>({
      method: 'POST',
      path: '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews',
      body: {
        apiVersion: 'authorization.k8s.io/v1',
        kind: 'SelfSubjectAccessReview',
        spec: { resourceAttributes: { verb, resource, ...(namespace ? { namespace } : {}) } }
      },
      timeoutMs: 15_000
    });
    return review.status?.allowed === true;
  }

  // ── Discovery ─────────────────────────────

  /**
   * Every resource the cluster serves, custom resources included. Cached until `refresh`, except a read that
   * missed a group (a slow or flaky API server): that one is tried again for the transient failures, and
   * believed for 30 seconds only, so a tree that came up partial completes without anyone asking.
   */
  async discover(refresh = false): Promise<KubeResourceInfo[]> {
    if (this.resources && !refresh) {
      const stale =
        this.partialSince !== undefined &&
        this.now() - this.partialSince > PARTIAL_DISCOVERY_TTL_MS;
      if (!stale) return this.resources;
    }
    // One read at a time: tabs, search and pollers that ask together share it.
    if (!this.discovering) {
      const known = refresh ? undefined : this.resources;
      this.discovering = this.discoverNow()
        .catch(err => {
          // Asking again about a tree that came up partial must not take away what it already showed.
          if (!known) throw err;
          this.partialSince = this.now();
          return known;
        })
        .finally(() => {
          this.discovering = undefined;
        });
    }
    return this.discovering;
  }

  private async discoverNow(): Promise<KubeResourceInfo[]> {
    const lists: Array<{ group: string; version: string; path: string }> = [];
    const core = await this.http.json<{ versions?: string[] }>({ path: '/api' });
    // `v1` is the only core version there has ever been.
    lists.push({
      group: '',
      version: core.versions?.includes('v1') ? 'v1' : (core.versions?.[0] ?? 'v1'),
      path: '/api/v1'
    });
    const apis = await this.http.json<{
      groups?: Array<{
        name: string;
        preferredVersion?: { version: string; groupVersion: string };
      }>;
    }>({ path: '/apis' });
    for (const group of apis.groups ?? []) {
      if (!group.preferredVersion) continue;
      lists.push({
        group: group.name,
        version: group.preferredVersion.version,
        path: `/apis/${group.preferredVersion.groupVersion}`
      });
    }

    const retryDelays = this.options.discoveryRetryMs ?? DEFAULT_DISCOVERY_RETRY_MS;
    let missed = false;
    const readGroup = async (entry: (typeof lists)[number]): Promise<KubeResourceInfo[]> => {
      const list = await this.http.json<{
        resources?: Array<{
          name: string;
          singularName?: string;
          namespaced: boolean;
          kind: string;
          verbs?: string[];
          shortNames?: string[];
        }>;
      }>({ path: entry.path });
      return (list.resources ?? [])
        .filter(r => !r.name.includes('/'))
        .map<KubeResourceInfo>(r => ({
          group: entry.group,
          version: entry.version,
          resource: r.name,
          kind: r.kind,
          singular: r.singularName || r.kind.toLowerCase(),
          namespaced: r.namespaced,
          verbs: r.verbs ?? [],
          shortNames: r.shortNames ?? []
        }));
    };

    const found = await mapLimit(lists, DISCOVERY_CONCURRENCY, async entry => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await readGroup(entry);
        } catch (error) {
          if (attempt < retryDelays.length && mayPass(error)) {
            await sleep(retryDelays[attempt]);
            continue;
          }
          // An aggregated API that is down (metrics, say) must not hide everything else. Only a failure that
          // may pass marks the read as partial: a 503 from a dead aggregated API stays the same for hours.
          if (mayPass(error)) missed = true;
          return [];
        }
      }
    });
    this.resources = found.flat();
    this.partialSince = missed ? this.now() : undefined;
    return this.resources;
  }

  private async resourceInfo(key: KubeResourceKey): Promise<KubeResourceInfo> {
    const all = await this.discover();
    const info = all.find(r => r.group === key.group && r.resource === key.resource);
    if (!info)
      throw new KubeApiError(`This cluster does not serve ${key.resource}.`, 404, 'NotFound');
    // The version discovery prefers, not whichever one an old tab remembered.
    return info;
  }

  /** The resource a manifest's `apiVersion` and `kind` name, at the version the manifest asked for. */
  private async resourceByKind(apiVersion: string, kind: string): Promise<KubeResourceInfo> {
    const slash = apiVersion.indexOf('/');
    const group = slash < 0 ? '' : apiVersion.slice(0, slash);
    const version = slash < 0 ? apiVersion : apiVersion.slice(slash + 1);
    const find = (all: KubeResourceInfo[]) =>
      all.find(r => r.group === group && r.kind === kind && !r.resource.includes('/'));
    // A custom resource defined a moment ago is not in the cache yet.
    const info = find(await this.discover()) ?? find(await this.discover(true));
    if (!info) {
      throw new KubeApiError(
        `This cluster does not know ${kind} (${apiVersion}).`,
        404,
        'NotFound'
      );
    }
    return { ...info, version };
  }

  // ── Reading ───────────────────────────────

  /** One page of a list, as the server prints it. */
  async list(key: KubeResourceKey, options: ListOptions = {}): Promise<KubeTableResult> {
    const info = await this.resourceInfo(key);
    const body = await this.http.json({
      path: resourcePath(info, { namespace: options.namespace }),
      query: {
        limit: options.limit ?? DEFAULT_PAGE,
        continue: options.continue,
        fieldSelector: options.fieldSelector,
        labelSelector: options.labelSelector,
        ...(options.withObjects ? { includeObject: 'Object' } : {})
      },
      accept: TABLE_ACCEPT
    });
    return toTableResult(info, body, options.withObjects);
  }

  /** The namespaces the account can see; empty (not an error) when it may not list them. */
  async namespaces(): Promise<string[]> {
    try {
      const body = await this.http.json<{ items?: Array<{ metadata?: { name?: string } }> }>({
        path: '/api/v1/namespaces'
      });
      return (body.items ?? [])
        .map(item => item.metadata?.name ?? '')
        .filter(Boolean)
        .sort();
    } catch (err) {
      if ((err as KubeApiError).status === 403) return [];
      throw err;
    }
  }

  private async rawObject(ref: KubeObjectRef): Promise<unknown> {
    const info = await this.resourceInfo(ref);
    return this.http.json({
      path: resourcePath(info, { namespace: ref.namespace, name: ref.name })
    });
  }

  /** Read one object, with Secret data stripped. */
  async object(ref: KubeObjectRef): Promise<Record<string, unknown>> {
    const raw = await this.rawObject(ref);
    return stripSecret(raw) as Record<string, unknown>;
  }

  /** An object with Secret values masked and bookkeeping dropped, as YAML or JSON. */
  async objectText(ref: KubeObjectRef, format: 'yaml' | 'json'): Promise<string> {
    const shown = toDisplayObject(await this.rawObject(ref));
    return format === 'json' ? JSON.stringify(shown, null, 2) : stringify(shown, { lineWidth: 0 });
  }

  /** One key of a Secret, decoded. The only way a value leaves the worker. */
  async revealSecret(ref: KubeObjectRef, key: string): Promise<string> {
    if (ref.group !== '' || ref.resource !== 'secrets')
      throw new KubeApiError('That is not a Secret.');
    return secretValue(await this.rawObject(ref), key);
  }

  /** Events about one object, newest last, as the server prints them. */
  async events(ref: KubeObjectRef): Promise<KubeTableResult> {
    const selectors = [`involvedObject.name=${ref.name}`];
    if (ref.kind) selectors.push(`involvedObject.kind=${ref.kind}`);
    return this.list(
      { group: '', version: 'v1', resource: 'events' },
      {
        namespace: ref.namespace,
        fieldSelector: selectors.join(',')
      }
    );
  }

  /**
   * The name of every object in the cluster, for the local search index: one cheap metadata-only request per
   * kind (paged), never a spec or a status. A kind this account may not list is left out, not an error.
   */
  async indexNames(): Promise<KubeIndexEntry[]> {
    const kinds = (await this.discover()).filter(isIndexed);
    const out: KubeIndexEntry[] = [];
    await mapLimit(kinds, INDEX_CONCURRENCY, async info => {
      let token: string | undefined;
      let fetched = 0;
      try {
        do {
          if (out.length >= INDEX_MAX_TOTAL) return;
          const page = await this.http.json<{
            metadata?: { continue?: string };
            items?: Array<{ metadata?: { name?: string; namespace?: string } }>;
          }>({
            path: resourcePath(info),
            query: { limit: INDEX_PAGE, continue: token },
            accept: METADATA_ACCEPT
          });
          for (const item of page.items ?? []) {
            const name = item.metadata?.name;
            if (!name) continue;
            out.push({
              group: info.group,
              version: info.version,
              resource: info.resource,
              kind: info.kind,
              ...(item.metadata?.namespace ? { namespace: item.metadata.namespace } : {}),
              name
            });
          }
          fetched += page.items?.length ?? 0;
          token = page.metadata?.continue || undefined;
        } while (token && fetched < INDEX_MAX_PER_KIND);
      } catch {
        // Not allowed, or a kind that failed: the rest of the cluster is still worth indexing.
      }
    });
    return out;
  }

  // ── Watching ──────────────────────────────

  /**
   * Follow a resource and report what changes, in batches. Reconnects on its own with the last version it
   * saw; if the server says that version is too old, it says `resync` and stops, and its owner reloads
   * the list and starts a new watch.
   */
  async watch(
    key: KubeResourceKey,
    options: {
      namespace?: string;
      resourceVersion?: string;
      name?: string;
      withObject?: boolean;
      labelSelector?: string;
      fieldSelector?: string;
    },
    onSignal: (signal: WatchSignal) => void
  ): Promise<WatchHandle> {
    const info = await this.resourceInfo(key);
    const controller = new AbortController();
    let version = options.resourceVersion;
    let pending: KubeWatchEvent[] = [];
    let timer: NodeJS.Timeout | undefined;

    const flush = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (pending.length === 0) return;
      const events = pending;
      pending = [];
      onSignal({ kind: 'events', events });
    };
    const push = (event: KubeWatchEvent) => {
      pending.push(event);
      if (pending.length >= WATCH_BATCH_MAX) flush();
      else timer ??= setTimeout(flush, WATCH_BATCH_MS);
    };

    const handle: WatchHandle = {
      stop: () => {
        controller.abort();
        if (timer) clearTimeout(timer);
        this.watches.delete(handle);
      }
    };
    this.watches.add(handle);

    const run = async () => {
      let backoff = 1000;
      while (!controller.signal.aborted) {
        try {
          const fieldSelectors: string[] = [];
          if (options.name) {
            fieldSelectors.push(`metadata.name=${options.name}`);
          }
          if (options.fieldSelector) {
            fieldSelectors.push(options.fieldSelector);
          }
          const res = await this.http.open({
            path: resourcePath(info, { namespace: options.namespace }),
            query: {
              watch: true,
              allowWatchBookmarks: true,
              resourceVersion: version,
              timeoutSeconds: WATCH_TIMEOUT_SECONDS,
              ...(options.withObject ? { includeObject: 'Object' } : {}),
              ...(options.labelSelector ? { labelSelector: options.labelSelector } : {}),
              ...(fieldSelectors.length > 0 ? { fieldSelector: fieldSelectors.join(',') } : {})
            },
            accept: TABLE_ACCEPT,
            signal: controller.signal,
            timeoutMs: (WATCH_TIMEOUT_SECONDS + 30) * 1000
          } satisfies KubeRequest);

          if ((res.statusCode ?? 0) >= 400) {
            const chunks: Buffer[] = [];
            for await (const chunk of res) chunks.push(chunk as Buffer);
            const body = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode === 410) {
              flush();
              onSignal({
                kind: 'resync',
                reason: 'The cluster no longer has that version of the list.'
              });
              return;
            }
            throw new KubeApiError(
              `The cluster refused the watch (${res.statusCode}).`,
              res.statusCode,
              body.slice(0, 200)
            );
          }

          const startedAt = Date.now();
          let buffered = '';
          for await (const chunk of res) {
            buffered += (chunk as Buffer).toString('utf8');
            let newline: number;
            while ((newline = buffered.indexOf('\n')) >= 0) {
              const line = buffered.slice(0, newline).trim();
              buffered = buffered.slice(newline + 1);
              if (!line) continue;
              const frame = JSON.parse(line) as { type?: string; object?: Obj };
              const object = frame.object ?? {};
              if (frame.type === 'ERROR') {
                const code = typeof object.code === 'number' ? object.code : 0;
                flush();
                if (code === 410) {
                  onSignal({
                    kind: 'resync',
                    reason: 'The cluster no longer has that version of the list.'
                  });
                  return;
                }
                throw new KubeApiError(String(object.message ?? 'The watch failed.'), code);
              }
              if (frame.type === 'BOOKMARK') {
                const meta = isRecord(object.metadata) ? object.metadata : {};
                if (typeof meta.resourceVersion === 'string') version = meta.resourceVersion;
                continue;
              }
              if (frame.type !== 'ADDED' && frame.type !== 'MODIFIED' && frame.type !== 'DELETED')
                continue;
              if (isRecord(object) && object.kind !== 'Table') {
                const ref = refOf(info, object);
                const stripped = stripSecret(object) as Record<string, unknown>;
                const created = isRecord(object.metadata)
                  ? object.metadata.creationTimestamp
                  : null;
                const row = [
                  ref.name,
                  ...(info.namespaced ? [ref.namespace ?? null] : []),
                  toCell(created)
                ];
                push({
                  type: frame.type as KubeWatchEvent['type'],
                  ref,
                  row,
                  ...(options.withObject ? { object: stripped } : {})
                });
              } else {
                const { rows, refs, objects } = tableRows(info, object, options.withObject);
                rows.forEach((row, index) => {
                  push({
                    type: frame.type as KubeWatchEvent['type'],
                    ref: refs[index],
                    row,
                    ...(options.withObject && objects && objects[index]
                      ? { object: objects[index] }
                      : {})
                  });
                });
              }
              // The newest version in the event: its last row, else the table's own.
              const eventRows = Array.isArray(object.rows) ? object.rows : [];
              const last = eventRows[eventRows.length - 1];
              const meta =
                isRecord(last) && isRecord(last.object) && isRecord(last.object.metadata)
                  ? last.object.metadata
                  : isRecord(object.metadata)
                    ? object.metadata
                    : {};
              if (typeof meta.resourceVersion === 'string') version = meta.resourceVersion;
            }
          }
          flush();
          // A server ends a watch cleanly after its timeout: go straight back, from where it left off. One
          // that hangs up at once, again and again, is backed off from like any other failure.
          if (Date.now() - startedAt >= 5000) {
            backoff = 1000;
            continue;
          }
        } catch (err) {
          if (controller.signal.aborted) return;
          flush();
          if ((err as KubeApiError).status === 401 || (err as KubeApiError).status === 403) {
            onSignal({ kind: 'ended', reason: errorMessage(err) });
            return;
          }
        }
        if (controller.signal.aborted) return;
        await new Promise<void>(resolve => {
          const onAbort = () => {
            clearTimeout(wait);
            resolve();
          };
          const wait = setTimeout(() => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve();
          }, backoff);
          controller.signal.addEventListener('abort', onAbort, { once: true });
        });
        backoff = Math.min(backoff * 2, 30_000);
      }
    };
    // However it ends (a resync, a refusal, a stop), it is no longer something to stop later.
    void run().finally(() => {
      if (timer) clearTimeout(timer);
      this.watches.delete(handle);
    });
    return handle;
  }

  /** A private socket whose connections go to a Service or pod of the cluster (port-forward). */
  tunnel(target: KubeTunnelTarget, onProblem?: (message: string) => void): Promise<KubeTunnel> {
    return openKubeTunnel({ http: this.http, config: () => this.kubeConfig() }, target, onProblem);
  }

  /** Local ports on 127.0.0.1 that lead to a Service or pod (several at once). */
  localForward(
    target: KubeForwardTarget,
    pairs: KubeForwardPair[],
    onProblem?: (message: string) => void
  ): Promise<OpenedForward> {
    return openLocalForward(
      { http: this.http, config: () => this.kubeConfig() },
      target,
      pairs,
      onProblem
    );
  }

  /** Change the cluster. The worker has already checked the read-only switch. */
  write(
    action: KubeWriteAction,
    progress?: (line: string) => void,
    signal?: AbortSignal
  ): Promise<KubeWriteResult> {
    return performWrite(
      {
        http: this.http,
        info: key => this.resourceInfo(key),
        byKind: (apiVersion, kind) => this.resourceByKind(apiVersion, kind),
        progress,
        signal,
        ...this.options.timing
      },
      action
    );
  }

  /** Follow or read a pod's log. */
  logs(
    pod: PodRef,
    options: LogOptions,
    onSignal: (signal: StreamSignal) => void
  ): Promise<StreamHandle> {
    return startLogs(this.http, pod, options, onSignal);
  }

  /** Helm releases, read from the Secrets Helm keeps (no helm binary). */
  helmReleases(namespace?: string): Promise<KubeHelmRelease[]> {
    return listReleases(this.http, namespace);
  }

  helmRelease(namespace: string, name: string, revision?: number): Promise<KubeHelmReleaseDetail> {
    return getRelease(this.http, namespace, name, revision);
  }

  /** CPU and memory in use now (metrics-server); `available: false` when the cluster has none. */
  metrics(kind: KubeMetrics['kind'], namespace?: string): Promise<KubeMetrics> {
    return readMetrics(this.http, kind, namespace);
  }

  /** CPU, memory, network and filesystem range metrics from Prometheus. */
  promRange(req: KubePromRangeRequest): Promise<KubePromRangeResult> {
    return queryPromRange(this.http, req, this.promServices);
  }

  /** Probe if Prometheus is reachable for the given settings. */
  promTest(req: KubePromTestRequest): Promise<KubePromTestResult> {
    return testPrometheus(this.http, req, this.promServices);
  }

  /** What the signed-in account may do in a namespace (empty: the cluster-wide rules). */
  rbacRules(namespace: string): Promise<KubeRbacRules> {
    return rulesReview(this.http, namespace);
  }

  /** One question: may the signed-in account do this? */
  rbacCan(check: KubeAccessCheck): Promise<KubeAccessAnswer> {
    return canI(this.http, check);
  }

  /** Who the cluster's roles and bindings let do something. */
  rbacWhoCan(check: KubeAccessCheck): Promise<KubeRbacWhoCan> {
    return whoCan(this.http, check);
  }

  /** The logs of every pod a selector matches, as one stream. */
  mergedLogs(spec: MergedLogSpec, onSignal: (signal: StreamSignal) => void): Promise<StreamHandle> {
    return startMergedLogs(this.http, spec, onSignal, this.options.logTiming);
  }

  /** A shell (or any command) in a container, on a terminal. */
  async exec(
    pod: PodRef,
    options: ExecOptions,
    onSignal: (signal: StreamSignal) => void
  ): Promise<StreamHandle> {
    return startExec(await this.kubeConfig(), pod, options, onSignal);
  }

  /** Stop everything this client started. */
  close(): void {
    for (const handle of [...this.watches]) handle.stop();
    this.promServices.clear();
    this.cached = undefined;
  }
}
