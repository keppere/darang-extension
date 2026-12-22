import { isRecord } from '@shared/utils/guards';
// What to send to change an object from `a` to `b`: a JSON merge patch (any kind) or, for the built-in kinds, a
// strategic merge patch that keeps concurrent edits to other items of a list.

export type Obj = Record<string, unknown>;
/** A step down a document: a key, or the list item whose `key` field is `value`. */
export type Seg = string | { key: string; value: unknown };

type Json = unknown;

/** The same value whatever order an object's keys came in (YAML and the API server need not agree). */
const canonical = (value: Json): Json =>
  Array.isArray(value)
    ? value.map(canonical)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, canonical(value[key])])
        )
      : value;

export const deepEqual = (a: Json, b: Json): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * What to change in `a` to get `b`, as a JSON merge patch (RFC 7386): objects are compared key by key, a key that
 * is gone becomes `null`, and anything else (a list, a scalar) is replaced whole. `undefined`: nothing changed.
 */
export function mergePatch(a: Json, b: Json): Json | undefined {
  if (deepEqual(a, b)) return undefined;
  if (!isRecord(a) || !isRecord(b)) return b;
  const out: Obj = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!(key in b)) out[key] = null;
    else if (!(key in a)) out[key] = b[key];
    else {
      const inner = mergePatch(a[key], b[key]);
      if (inner !== undefined) out[key] = inner;
    }
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** The paths a merge patch writes to (a list or a scalar is one path; an object goes down). */
export function patchedPaths(patch: Obj, prefix: Seg[] = []): Seg[][] {
  return Object.entries(patch).flatMap(([key, value]) =>
    // An emptied map (`nodeSelector: {}`) is a write to that path as much as a scalar is.
    isRecord(value) && Object.keys(value).length > 0
      ? patchedPaths(value, [...prefix, key])
      : [[...prefix, key]]
  );
}

export function valueAt(doc: Json, path: Seg[]): Json {
  return path.reduce<Json>((node, seg) => {
    if (typeof seg === 'string') return isRecord(node) ? node[seg] : undefined;
    return Array.isArray(node)
      ? node.find(item => isRecord(item) && deepEqual(item[seg.key], seg.value))
      : undefined;
  }, doc);
}

export const describePath = (path: Seg[]): string =>
  path
    .map(seg => (typeof seg === 'string' ? seg : `[${seg.key}=${String(seg.value)}]`))
    .join('.')
    .replace(/\.\[/g, '[');

// ── strategic merge patch ────────────────────

/**
 * Groups whose kinds the API server patches with `application/strategic-merge-patch+json`. Custom resources and
 * aggregated APIs answer 415, so they never get one.
 */
const STRATEGIC_GROUPS = new Set([
  '',
  'apps',
  'batch',
  'autoscaling',
  'networking.k8s.io',
  'policy',
  'rbac.authorization.k8s.io',
  'storage.k8s.io',
  'scheduling.k8s.io',
  'node.k8s.io',
  'coordination.k8s.io',
  'discovery.k8s.io'
]);

export const supportsStrategicPatch = (group: string): boolean => STRATEGIC_GROUPS.has(group);

/** Lists the API server merges by a key field; any other list is replaced whole. */
const LIST_KEYS: Record<string, string> = {
  containers: 'name',
  initContainers: 'name',
  ephemeralContainers: 'name',
  volumes: 'name',
  env: 'name',
  volumeMounts: 'mountPath',
  volumeDevices: 'devicePath',
  imagePullSecrets: 'name',
  hostAliases: 'ip',
  topologySpreadConstraints: 'topologyKey'
};

const CONTAINER_LISTS = new Set(['containers', 'initContainers', 'ephemeralContainers']);

/**
 * The merge key of the list at `path`, if the API server merges it. `ports` is a container's (key `containerPort`)
 * or a Service's (key `port`); other `ports` lists (NetworkPolicy, Ingress backends) are replaced.
 */
function listKey(path: Seg[]): string | undefined {
  const last = path[path.length - 1];
  if (typeof last !== 'string') return undefined;
  if (last === 'ports') {
    const parent = path[path.length - 2];
    const grand = path[path.length - 3];
    if (typeof parent === 'object' && typeof grand === 'string' && CONTAINER_LISTS.has(grand)) {
      return 'containerPort';
    }
    return path.length === 2 && path[0] === 'spec' ? 'port' : undefined;
  }
  return LIST_KEYS[last];
}

/**
 * Lists the API server merges as sets, where sending a shorter list does not remove anything. Editing one of
 * these falls back to a JSON merge patch (which replaces the list).
 */
const UNSAFE_LISTS = new Set(['finalizers', 'ownerReferences']);

export interface PatchPlan {
  patch: Obj;
  /** What the patch writes to, to compare against the live object. */
  paths: Seg[][];
  contentType: 'application/merge-patch+json' | 'application/strategic-merge-patch+json';
}

class Unsafe extends Error {}

/** A keyed list of objects that can be diffed item by item: every item has the key, and no two share it. */
function keyedItems(list: unknown[], key: string): Map<string, Obj> | undefined {
  const out = new Map<string, Obj>();
  for (const item of list) {
    if (!isRecord(item) || !(key in item)) return undefined;
    const id = JSON.stringify(canonical(item[key]));
    if (out.has(id)) return undefined;
    out.set(id, item);
  }
  return out;
}

function strategicDiff(a: Json, b: Json, path: Seg[], paths: Seg[][]): Json | undefined {
  if (deepEqual(a, b)) return undefined;
  const last = path[path.length - 1];
  if (typeof last === 'string' && UNSAFE_LISTS.has(last)) throw new Unsafe(last);

  if (isRecord(a) && isRecord(b)) {
    const out: Obj = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(key in b)) {
        // Taking a set-like list away entirely is as unsafe to say strategically as shortening it.
        if (UNSAFE_LISTS.has(key)) throw new Unsafe(key);
        out[key] = null;
        paths.push([...path, key]);
      } else if (!(key in a)) {
        out[key] = b[key];
        paths.push([...path, key]);
      } else {
        const inner = strategicDiff(a[key], b[key], [...path, key], paths);
        if (inner !== undefined) out[key] = inner;
      }
    }
    return Object.keys(out).length === 0 ? undefined : out;
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    const key = listKey(path);
    const before = key ? keyedItems(a, key) : undefined;
    const after = key ? keyedItems(b, key) : undefined;
    if (!key || !before || !after) {
      // A list the server replaces whole (or one we cannot match item by item).
      paths.push(path);
      return b;
    }
    const out: unknown[] = [];
    for (const [id, item] of after) {
      const was = before.get(id);
      const at: Seg[] = [...path, { key, value: item[key] }];
      if (!was) {
        out.push(item);
        paths.push(at);
        continue;
      }
      const inner = strategicDiff(was, item, at, paths);
      if (inner !== undefined) out.push({ ...(inner as Obj), [key]: item[key] });
    }
    for (const [id, item] of before) {
      if (after.has(id)) continue;
      out.push({ [key]: item[key], $patch: 'delete' });
      paths.push([...path, { key, value: item[key] }]);
    }
    return out.length === 0 ? undefined : out;
  }

  paths.push(path);
  return b;
}

/**
 * The patch for an edit of a built-in kind: items of the usual lists (containers, env, volumes…) are patched one
 * by one, so a controller or a colleague changing another container meanwhile is not a conflict. `undefined` when
 * the edit touches something a strategic patch would get wrong (a finalizer, an owner reference): use
 * {@link mergePlan} then.
 */
export function strategicPlan(a: Obj, b: Obj): PatchPlan | undefined | 'nothing' {
  const paths: Seg[][] = [];
  try {
    const patch = strategicDiff(a, b, [], paths);
    if (patch === undefined) return 'nothing';
    return { patch: patch as Obj, paths, contentType: 'application/strategic-merge-patch+json' };
  } catch (err) {
    if (err instanceof Unsafe) return undefined;
    throw err;
  }
}

/** The JSON merge patch for an edit, as V1 sent it. */
export function mergePlan(a: Obj, b: Obj): PatchPlan | 'nothing' {
  const patch = mergePatch(a, b) as Obj | undefined;
  if (!patch) return 'nothing';
  return { patch, paths: patchedPaths(patch), contentType: 'application/merge-patch+json' };
}
