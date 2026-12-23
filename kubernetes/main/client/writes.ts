import { parse, parseAllDocuments, stringify } from 'yaml';
import type {
  KubeObjectRef,
  KubeResourceInfo,
  KubeWriteAction,
  KubeWriteResult
} from '@ext/kubernetes/shared/types';
import { KUBE_RESTARTABLE, KUBE_SCALABLE, kubeKindKey } from '@ext/kubernetes/shared/kubeResources';
import { isValidNamespace, isValidObjectName } from '@ext/kubernetes/shared/kubeNames';
import { KubeApiError } from './errors';
import type { KubeHttp } from './http';
import { resourcePath } from './paths';
import { rollbackRelease } from './helm';
import { toDisplayObject } from './redact';
import {
  deepEqual,
  describePath,
  mergePlan,
  mergePatch,
  strategicPlan,
  supportsStrategicPatch,
  valueAt,
  type Obj,
  type PatchPlan
} from './patch';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';
import { sleep as sleepMs } from '@shared/utils/async';

/** What the writer needs from the client. */
export interface WriteContext {
  http: KubeHttp;
  info(ref: Pick<KubeObjectRef, 'group' | 'version' | 'resource'>): Promise<KubeResourceInfo>;
  /** The resource a manifest's `apiVersion` and `kind` stand for. */
  byKind?(apiVersion: string, kind: string): Promise<KubeResourceInfo>;
  /** A line about a change that takes a while (a drain waiting for pods), for the window that asked. */
  progress?: (line: string) => void;
  /** Aborted when the window stops listening: a drain stops waiting (the pods already asked still leave). */
  signal?: AbortSignal;
  /** Time, so a drain that waits can be tested without waiting. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How often a drain looks at the pods it asked to leave, and retries one a budget refused. */
  pollMs?: number;
  retryMs?: number;
}

const FIELD_MANAGER = 'darang';
const MAX_REPLICAS = 10_000;
const label = (ref: KubeObjectRef) => `${(ref.kind ?? ref.resource).toLowerCase()}/${ref.name}`;

/** Make one change to the cluster. Throws a {@link KubeApiError} (the server's own message) when it is refused. */
export async function performWrite(
  ctx: WriteContext,
  action: KubeWriteAction
): Promise<KubeWriteResult> {
  switch (action.type) {
    case 'apply':
      return apply(ctx, action.ref, action.yaml, action.original, action.dryRun);
    case 'delete': {
      const info = await ctx.info(action.ref);
      try {
        await ctx.http.json({
          method: 'DELETE',
          path: resourcePath(info, { namespace: action.ref.namespace, name: action.ref.name }),
          query: { propagationPolicy: 'Background' }
        });
      } catch (err) {
        // The goal of a delete is that the object is not there: a cluster that never had it, or already lost it (a pod its controller
        // replaced a moment ago), has nothing left to refuse.
        if (err instanceof KubeApiError && err.status === 404) {
          return { summary: `${label(action.ref)} was already gone.` };
        }
        throw err;
      }
      return { summary: `Deleted ${label(action.ref)}.` };
    }
    case 'scale': {
      if (!KUBE_SCALABLE.has(kubeKindKey(action.ref))) {
        throw new KubeApiError(`${action.ref.kind ?? action.ref.resource} cannot be scaled.`);
      }
      const { replicas } = action;
      if (!Number.isInteger(replicas) || replicas < 0 || replicas > MAX_REPLICAS) {
        throw new KubeApiError(`${replicas} is not a number of replicas.`);
      }
      const info = await ctx.info(action.ref);
      await ctx.http.json({
        method: 'PATCH',
        path: `${resourcePath(info, { namespace: action.ref.namespace, name: action.ref.name })}/scale`,
        body: { spec: { replicas } },
        contentType: 'application/merge-patch+json'
      });
      return { summary: `Scaled ${label(action.ref)} to ${replicas}.` };
    }
    case 'restart': {
      if (!KUBE_RESTARTABLE.has(kubeKindKey(action.ref))) {
        throw new KubeApiError(`${action.ref.kind ?? action.ref.resource} cannot be restarted.`);
      }
      const info = await ctx.info(action.ref);
      await ctx.http.json({
        method: 'PATCH',
        path: resourcePath(info, { namespace: action.ref.namespace, name: action.ref.name }),
        body: {
          spec: {
            template: {
              metadata: {
                annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() }
              }
            }
          }
        },
        contentType: 'application/strategic-merge-patch+json'
      });
      return { summary: `Restarting ${label(action.ref)}.` };
    }
    case 'helm-rollback':
      if (!ctx.byKind) throw new KubeApiError('Rolling back is not available here.');
      return rollbackRelease({ http: ctx.http, byKind: ctx.byKind }, action);
    case 'create':
      return create(ctx, action.yaml, action.namespace, action.dryRun);
    case 'patch':
      return patchObject(ctx, action.ref, action.patch);
    case 'secret-set':
    case 'secret-delete-key':
      return secretKey(ctx, action);
    case 'cordon':
      if (typeof action.unschedulable !== 'boolean') {
        throw new KubeApiError('Cordon or uncordon: unschedulable must be true or false.');
      }
      return cordon(ctx, action.ref, action.unschedulable);
    case 'drain':
      return drain(ctx, action.ref, action.waitSeconds);
    default:
      throw new KubeApiError(`Unknown change "${(action as { type?: string }).type}".`);
  }
}

// ── apply ────────────────────────────────────

export { mergePatch };

/**
 * What the server fills in or counts for itself: not part of what the user edited. `status` is the controllers':
 * a patch to the object itself never changes it, so a block deleted from the editor must not become a delete.
 */
function withoutBookkeeping(doc: Obj): Obj {
  const copy: Obj = { ...doc };
  delete copy.status;
  if (isRecord(copy.metadata)) {
    const metadata = { ...copy.metadata };
    for (const field of ['resourceVersion', 'managedFields', 'generation']) delete metadata[field];
    copy.metadata = metadata;
  }
  return copy;
}

function parseManifest(text: string, what: string): Obj {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (err) {
    throw new KubeApiError(`${what} is not valid YAML: ${errorMessage(err)}`);
  }
  if (!isRecord(doc)) throw new KubeApiError('The manifest must be one object.');
  return doc;
}

async function apply(
  ctx: WriteContext,
  ref: KubeObjectRef,
  yamlText: string,
  originalText: string,
  dryRun: boolean
): Promise<KubeWriteResult> {
  if (yamlText.length > 2_000_000 || originalText.length > 2_000_000) {
    throw new KubeApiError('That manifest is too large.');
  }
  // The YAML on screen has a Secret's values masked: applying it would overwrite them with the mask. Refused by
  // the spelling before asking the cluster, and again by what the server says the kind is.
  const secret = () =>
    new KubeApiError('A Secret cannot be edited here: its values are never shown.');
  if (!ref.group && ref.resource.toLowerCase().startsWith('secret')) throw secret();
  const info = await ctx.info(ref);
  if (info.kind === 'Secret') throw secret();

  const doc = parseManifest(yamlText, 'That');
  const original = parseManifest(originalText, 'The original');
  const metadata = isRecord(doc.metadata) ? doc.metadata : {};
  // The edit is of this object: a different name, namespace or kind would patch (or name) something else.
  if (metadata.name !== ref.name) {
    throw new KubeApiError('The name cannot be changed here: it would create another object.');
  }
  if ((metadata.namespace ?? undefined) !== (info.namespaced ? ref.namespace : undefined)) {
    throw new KubeApiError('The namespace cannot be changed here: it would create another object.');
  }
  if (doc.kind !== info.kind) {
    throw new KubeApiError(`The kind must stay ${info.kind}.`);
  }
  const apiVersion = info.group ? `${info.group}/${info.version}` : info.version;
  if (doc.apiVersion !== apiVersion) {
    throw new KubeApiError(`The apiVersion must stay ${apiVersion}.`);
  }
  // `uid` and `creationTimestamp` identify the object: editing them is never what was meant.
  for (const field of ['uid', 'creationTimestamp']) {
    const was = isRecord(original.metadata) ? original.metadata[field] : undefined;
    if (was !== metadata[field]) throw new KubeApiError(`metadata.${field} cannot be changed.`);
  }

  const path = resourcePath(info, { namespace: ref.namespace, name: ref.name });
  const before = withoutBookkeeping(original);
  const after = withoutBookkeeping(doc);
  // A built-in kind is patched item by item in its lists; anything else (or an edit a strategic patch would get
  // wrong) is a JSON merge patch of what changed.
  let plan: PatchPlan | 'nothing' =
    (supportsStrategicPatch(info.group) ? strategicPlan(before, after) : undefined) ??
    mergePlan(before, after);
  if (plan === 'nothing') {
    const live = (await ctx.http.json<Obj>({ path })) ?? {};
    return {
      summary: 'Nothing was changed.',
      yaml: stringify(toDisplayObject(live), { lineWidth: 0 })
    };
  }

  // Twice at most: the object is read, checked against what the user started from, and patched on the version
  // that was read. If it moves in between (a controller counting replicas), that is read again, not overwritten.
  // Moving to another patch format is not a second look at a moved object: each has its own one retry.
  let conflicts = 0;
  for (;;) {
    const { patch, paths, contentType } = plan;
    const live = (await ctx.http.json<Obj>({ path })) ?? {};
    // Only what the user edited is sent, so what the cluster changed elsewhere meanwhile is fine. A field they
    // edited that the cluster changed too is not: say so, rather than overwrite it.
    const clashes = paths
      .filter(p => !deepEqual(valueAt(original, p), valueAt(live, p)))
      .map(describePath);
    if (clashes.length > 0) {
      throw new KubeApiError(
        `The object changed while you were editing: ${clashes.slice(0, 3).join(', ')}${clashes.length > 3 ? '…' : ''}. Reload it and edit again.`,
        409,
        'Conflict'
      );
    }
    const version = isRecord(live.metadata) ? live.metadata.resourceVersion : undefined;
    try {
      const result = await ctx.http.json({
        method: 'PATCH',
        path,
        query: { fieldManager: FIELD_MANAGER, dryRun: dryRun ? 'All' : undefined },
        body: JSON.stringify(
          version
            ? {
                ...patch,
                metadata: {
                  ...(isRecord(patch.metadata) ? patch.metadata : {}),
                  resourceVersion: version
                }
              }
            : patch
        ),
        contentType
      });
      return {
        summary: dryRun ? 'The server accepts these changes.' : `Applied ${label(ref)}.`,
        yaml: stringify(toDisplayObject(result), { lineWidth: 0 })
      };
    } catch (err) {
      const status = (err as KubeApiError).status;
      if (status === 409 && conflicts++ === 0) continue;
      // An aggregated or unusual kind that does not take a strategic patch: send the plain merge patch instead.
      if (status === 415 && contentType === 'application/strategic-merge-patch+json') {
        plan = mergePlan(before, after);
        if (plan === 'nothing') throw err;
        continue;
      }
      throw err;
    }
  }
}

// ── create ───────────────────────────────────

const MAX_CREATE_DOCUMENTS = 50;

interface Planned {
  info: KubeResourceInfo;
  namespace?: string;
  doc: Obj;
}

/**
 * Create the objects in some YAML, in order. Everything is checked (every kind known to the cluster, every
 * namespace named) before the first is sent, so a typo in the last document does not leave the first behind.
 */
async function create(
  ctx: WriteContext,
  text: string,
  defaultNamespace: string | undefined,
  dryRun: boolean
): Promise<KubeWriteResult> {
  if (typeof text !== 'string' || text.length > 2_000_000) {
    throw new KubeApiError('That manifest is too large.');
  }
  if (!ctx.byKind) throw new KubeApiError('Creating objects is not available here.');
  const parsed = parseAllDocuments(text);
  const docs: Obj[] = [];
  for (const [index, document] of parsed.entries()) {
    if (document.errors.length > 0) {
      throw new KubeApiError(
        `Document ${index + 1} is not valid YAML: ${document.errors[0].message}`
      );
    }
    const doc = document.toJS();
    if (doc === null || doc === undefined) continue; // an empty document between two ---
    if (!isRecord(doc)) throw new KubeApiError(`Document ${index + 1} must be an object.`);
    docs.push(doc);
  }
  if (docs.length === 0) throw new KubeApiError('There is nothing to create.');
  if (docs.length > MAX_CREATE_DOCUMENTS) {
    throw new KubeApiError(`At most ${MAX_CREATE_DOCUMENTS} objects can be created at once.`);
  }

  const plan: Planned[] = [];
  for (const [index, doc] of docs.entries()) {
    const where = `Document ${index + 1}`;
    if (typeof doc.apiVersion !== 'string' || typeof doc.kind !== 'string') {
      throw new KubeApiError(`${where} needs an apiVersion and a kind.`);
    }
    const metadata = isRecord(doc.metadata) ? { ...doc.metadata } : {};
    if (typeof metadata.name !== 'string' || !isValidObjectName(metadata.name)) {
      throw new KubeApiError(
        `${where} (${doc.kind}) needs a name: letters, digits, "-", "_", "." and ":".`
      );
    }
    const info = await ctx.byKind(doc.apiVersion, doc.kind);
    let namespace: string | undefined;
    if (info.namespaced) {
      namespace =
        typeof metadata.namespace === 'string' && metadata.namespace
          ? metadata.namespace
          : defaultNamespace;
      if (!namespace || !isValidNamespace(namespace)) {
        throw new KubeApiError(`${where} (${doc.kind} ${metadata.name}) needs a namespace.`);
      }
      metadata.namespace = namespace;
    } else {
      delete metadata.namespace;
    }
    plan.push({ info, namespace, doc: { ...doc, metadata } });
  }

  const done: string[] = [];
  const shown: string[] = [];
  for (const { info, namespace, doc } of plan) {
    const name = `${info.kind.toLowerCase()}/${(doc.metadata as Obj).name}`;
    try {
      const created = await ctx.http.json({
        method: 'POST',
        path: resourcePath(info, { namespace }),
        query: { fieldManager: FIELD_MANAGER, dryRun: dryRun ? 'All' : undefined },
        body: doc
      });
      done.push(name);
      shown.push(stringify(toDisplayObject(created ?? {}), { lineWidth: 0 }));
    } catch (err) {
      const status = (err as KubeApiError).status;
      const before =
        done.length > 0 && !dryRun ? ` ${done.length} created before it: ${done.join(', ')}.` : '';
      throw new KubeApiError(
        `${name}: ${errorMessage(err)}${before}`,
        status,
        (err as KubeApiError).reason
      );
    }
  }
  const what = done.length === 1 ? done[0] : `${done.length} objects`;
  return {
    summary: dryRun ? `The server accepts ${what}.` : `Created ${what}.`,
    yaml: shown.join('---\n'),
    details: done
  };
}

// ── patch ────────────────────────────────────

const MAX_PATCH_BYTES = 100_000;

/** A merge patch to labels, annotations and spec: the small changes the cluster-specific actions make. */
async function patchObject(
  ctx: WriteContext,
  ref: KubeObjectRef,
  patch: Obj
): Promise<KubeWriteResult> {
  if (!ref.group && ref.resource.toLowerCase().startsWith('secret')) {
    throw new KubeApiError('A Secret is changed one key at a time.');
  }
  if (!isRecord(patch)) throw new KubeApiError('That is not a patch.');
  if (JSON.stringify(patch).length > MAX_PATCH_BYTES)
    throw new KubeApiError('That patch is too large.');
  for (const key of Object.keys(patch)) {
    if (key !== 'metadata' && key !== 'spec') {
      throw new KubeApiError('A patch here may change metadata and spec only.');
    }
  }
  if (isRecord(patch.metadata)) {
    for (const key of Object.keys(patch.metadata)) {
      if (key !== 'annotations' && key !== 'labels') {
        throw new KubeApiError(
          'A patch here may change metadata.annotations and metadata.labels only.'
        );
      }
    }
  } else if (patch.metadata !== undefined) {
    throw new KubeApiError('That is not a patch.');
  }
  const info = await ctx.info(ref);
  if (info.kind === 'Secret') throw new KubeApiError('A Secret is changed one key at a time.');
  await ctx.http.json({
    method: 'PATCH',
    path: resourcePath(info, { namespace: ref.namespace, name: ref.name }),
    query: { fieldManager: FIELD_MANAGER },
    body: patch,
    contentType: 'application/merge-patch+json'
  });
  return { summary: `Updated ${label(ref)}.` };
}

// ── Secret keys ──────────────────────────────

const SECRET_KEY = /^[-._a-zA-Z0-9]{1,253}$/;
const MAX_SECRET_VALUE = 1 << 20;

/** Set or remove one key of a Secret. The patch carries that key only, and the answer carries no values. */
async function secretKey(
  ctx: WriteContext,
  action: Extract<KubeWriteAction, { type: 'secret-set' | 'secret-delete-key' }>
): Promise<KubeWriteResult> {
  const { ref, key } = action;
  if (ref.group !== '' || ref.resource !== 'secrets')
    throw new KubeApiError('That is not a Secret.');
  if (!SECRET_KEY.test(key ?? '') || key === '.' || key === '..') {
    throw new KubeApiError('A Secret key is letters, digits, "-", "_" and ".".');
  }
  const info = await ctx.info(ref);
  if (info.kind !== 'Secret') throw new KubeApiError('That is not a Secret.');
  let value: string | null = null;
  if (action.type === 'secret-set') {
    if (typeof action.value !== 'string' || Buffer.byteLength(action.value) > MAX_SECRET_VALUE) {
      throw new KubeApiError('A Secret value is text of at most 1 MiB.');
    }
    value = Buffer.from(action.value, 'utf8').toString('base64');
  }
  await ctx.http.json({
    method: 'PATCH',
    path: resourcePath(info, { namespace: ref.namespace, name: ref.name }),
    query: { fieldManager: FIELD_MANAGER },
    body: { data: { [key]: value } },
    contentType: 'application/merge-patch+json'
  });
  return {
    summary:
      action.type === 'secret-set'
        ? `Set ${key} in secret/${ref.name}.`
        : `Removed ${key} from secret/${ref.name}.`
  };
}

// ── nodes ────────────────────────────────────

function requireNode(ref: KubeObjectRef): void {
  if (ref.group !== '' || ref.resource !== 'nodes') throw new KubeApiError('That is not a node.');
}

async function cordon(
  ctx: WriteContext,
  ref: KubeObjectRef,
  unschedulable: boolean
): Promise<KubeWriteResult> {
  requireNode(ref);
  const info = await ctx.info(ref);
  await ctx.http.json({
    method: 'PATCH',
    path: resourcePath(info, { name: ref.name }),
    body: { spec: { unschedulable } },
    contentType: 'application/merge-patch+json'
  });
  return { summary: unschedulable ? `Cordoned ${ref.name}.` : `Uncordoned ${ref.name}.` };
}

interface PodItem {
  metadata?: {
    name?: string;
    namespace?: string;
    uid?: string;
    ownerReferences?: Array<{ kind?: string }>;
    annotations?: Record<string, string>;
  };
  status?: { phase?: string };
}

const MAX_DRAIN_WAIT_SECONDS = 600;

/** Whether a pod is gone: not found, or replaced by another with the same name (a StatefulSet's). */
async function podIsGone(
  ctx: WriteContext,
  namespace: string,
  name: string,
  uid?: string
): Promise<boolean> {
  try {
    const pod = await ctx.http.json<PodItem>({
      path: `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`
    });
    return !!uid && !!pod?.metadata?.uid && pod.metadata.uid !== uid;
  } catch (err) {
    return (err as KubeApiError).status === 404;
  }
}

/**
 * Cordon a node and ask its pods to leave. With `waitSeconds` it then waits, as `kubectl drain` does: a pod a
 * disruption budget refuses (429) is asked again until the time is up, and the pods that were asked are watched
 * until they have stopped. Without it, it returns once every pod has been asked.
 */
async function drain(
  ctx: WriteContext,
  ref: KubeObjectRef,
  waitSeconds = 0
): Promise<KubeWriteResult> {
  requireNode(ref);
  if (!Number.isFinite(waitSeconds) || waitSeconds < 0) {
    throw new KubeApiError('The time to wait must be zero or more seconds.');
  }
  const wait = Math.min(Math.floor(waitSeconds), MAX_DRAIN_WAIT_SECONDS);
  const sleep = ctx.sleep ?? sleepMs;
  const now = ctx.now ?? Date.now;
  const pollMs = ctx.pollMs ?? 2000;
  const retryMs = ctx.retryMs ?? 5000;
  const say = (line: string) => ctx.progress?.(line);

  await cordon(ctx, ref, true);
  say(`Cordoned ${ref.name}.`);
  const list = await ctx.http.json<{ items?: PodItem[] }>({
    path: '/api/v1/pods',
    query: { fieldSelector: `spec.nodeName=${ref.name}` }
  });

  interface Target {
    id: string;
    namespace: string;
    name: string;
    uid?: string;
  }
  const skipped: string[] = [];
  const blocked: string[] = [];
  const stopped: string[] = [];
  let pending: Target[] = [];
  for (const pod of list.items ?? []) {
    const name = pod.metadata?.name;
    const namespace = pod.metadata?.namespace;
    if (!name || !namespace) continue;
    const id = `${namespace}/${name}`;
    if (pod.metadata?.ownerReferences?.some(o => o.kind === 'DaemonSet')) {
      skipped.push(`${id} (DaemonSet)`);
      continue;
    }
    // A static pod is a mirror of a file on the node: deleting the mirror only makes the kubelet make another.
    if (pod.metadata?.annotations && 'kubernetes.io/config.mirror' in pod.metadata.annotations) {
      skipped.push(`${id} (static)`);
      continue;
    }
    pending.push({ id, namespace, name, uid: pod.metadata?.uid });
  }

  const asked: Target[] = [];
  const deadline = now() + wait * 1000;
  const refused = new Map<string, string>();
  for (;;) {
    const next: Target[] = [];
    for (const pod of pending) {
      try {
        await ctx.http.json({
          method: 'POST',
          path: `/api/v1/namespaces/${encodeURIComponent(pod.namespace)}/pods/${encodeURIComponent(pod.name)}/eviction`,
          body: {
            apiVersion: 'policy/v1',
            kind: 'Eviction',
            metadata: { name: pod.name, namespace: pod.namespace }
          }
        });
        refused.delete(pod.id);
        asked.push(pod);
        say(`Asked ${pod.id} to leave.`);
      } catch (err) {
        const status = (err as KubeApiError).status;
        // A pod that is gone already is as good as evicted. A 404 can also mean the server has no eviction API
        // at all, so look at the pod before believing it; a budget that forbids it is the reason to say.
        if (status === 404 && (await podIsGone(ctx, pod.namespace, pod.name))) asked.push(pod);
        else if (status === 429 && wait > 0) {
          refused.set(pod.id, errorMessage(err));
          next.push(pod);
        } else blocked.push(`${pod.id}: ${errorMessage(err)}`);
      }
    }
    pending = next;
    if (pending.length === 0 || now() + retryMs > deadline || ctx.signal?.aborted) break;
    say(`${pending.length} pod(s) are protected by a disruption budget; trying again.`);
    await sleep(retryMs);
  }
  for (const pod of pending) blocked.push(`${pod.id}: ${refused.get(pod.id) ?? 'refused'}`);

  // Wait for the pods that were asked to leave to stop.
  let waiting = asked;
  if (wait > 0) {
    let last = -1;
    while (waiting.length > 0) {
      const still: Target[] = [];
      for (const pod of waiting) {
        if (await podIsGone(ctx, pod.namespace, pod.name, pod.uid)) {
          stopped.push(pod.id);
          say(`${pod.id} has stopped.`);
        } else still.push(pod);
      }
      waiting = still;
      if (waiting.length === 0 || now() + pollMs > deadline || ctx.signal?.aborted) break;
      if (waiting.length !== last) say(`Waiting for ${waiting.length} pod(s) to stop…`);
      last = waiting.length;
      await sleep(pollMs);
    }
  }

  const counts = wait > 0 ? [`${stopped.length} stopped`] : [`${asked.length} asked to leave`];
  if (wait > 0 && waiting.length) counts.push(`${waiting.length} still stopping`);
  if (skipped.length) counts.push(`${skipped.length} left in place`);
  if (blocked.length) counts.push(`${blocked.length} could not be evicted`);
  if (ctx.signal?.aborted) say('Stopped waiting. The pods that were asked to leave still will.');
  const summary = `Cordoned ${ref.name}: ${counts.join(', ')}.`;
  say(summary);
  return {
    summary,
    details: [
      ...(wait > 0
        ? [...stopped.map(p => `stopped ${p}`), ...waiting.map(p => `still stopping ${p.id}`)]
        : asked.map(p => `asked to leave ${p.id}`)),
      ...skipped.map(p => `left ${p}`),
      ...blocked.map(p => `blocked ${p}`)
    ]
  };
}
