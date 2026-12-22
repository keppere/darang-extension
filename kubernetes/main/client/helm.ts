import { gunzipSync, gzipSync } from 'node:zlib';
import { parseAllDocuments, stringify } from 'yaml';
import type {
  KubeHelmRelease,
  KubeHelmReleaseDetail,
  KubeHelmRevision,
  KubeHelmStatus,
  KubeResourceInfo,
  KubeWriteResult
} from '@ext/kubernetes/shared/types';
import { KubeApiError } from './errors';
import type { KubeHttp } from './http';
import { resourcePath } from './paths';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

type Obj = Record<string, unknown>;
const objects = (value: unknown): Obj[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

const DNS = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const RELEASE_TYPE = 'helm.sh/release.v1';
const METADATA_ACCEPT = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';
const MAX_RELEASES = 300;
const MAX_REVISIONS = 1000;
const DECODE_CONCURRENCY = 6;
const FIELD_MANAGER = 'darang';
const enc = encodeURIComponent;

/** What Helm records of a release (the parts read here; the rest is carried through a rollback untouched). */
interface HelmRelease extends Obj {
  name: string;
  namespace: string;
  version: number;
  info: Obj;
  chart: Obj;
  config?: Obj;
  manifest?: string;
  hooks?: Obj[];
}

/** The most a decoded release may take: Helm's own limit on a release is far below this. */
const MAX_RELEASE_BYTES = 64 * 1024 * 1024;

// ── the Secret Helm keeps a revision in ──────

/**
 * Helm stores a revision as a Secret named `sh.helm.release.v1.<name>.v<N>` whose `release` key holds
 * base64(gzip(JSON)); the API serves that value base64-encoded once more.
 */
export function decodeRelease(secretData: string): HelmRelease {
  const helmString = Buffer.from(secretData, 'base64').toString('utf8');
  let bytes = Buffer.from(helmString, 'base64');
  // Helm gzips unless the release is tiny; a gzip stream starts with 1f 8b.
  // Bounded: a Secret is at most 1 MiB, so a stream that inflates past this is not a release, it is a bomb.
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)
    bytes = gunzipSync(bytes, { maxOutputLength: MAX_RELEASE_BYTES });
  const release = JSON.parse(bytes.toString('utf8')) as unknown;
  if (!isRecord(release) || typeof release.name !== 'string' || !isRecord(release.info)) {
    throw new KubeApiError('That is not a Helm release.');
  }
  return {
    ...release,
    name: release.name,
    namespace: str(release.namespace),
    version: Number(release.version ?? 0),
    info: release.info,
    chart: isRecord(release.chart) ? release.chart : {}
  } as HelmRelease;
}

/** The value for the Secret's `release` key, in the form {@link decodeRelease} reads. */
export function encodeRelease(release: HelmRelease): string {
  const helmString = gzipSync(Buffer.from(JSON.stringify(release), 'utf8')).toString('base64');
  return Buffer.from(helmString, 'utf8').toString('base64');
}

const secretName = (name: string, revision: number) => `sh.helm.release.v1.${name}.v${revision}`;

const STATUSES = new Set<string>([
  'deployed',
  'superseded',
  'failed',
  'uninstalled',
  'uninstalling',
  'pending-install',
  'pending-upgrade',
  'pending-rollback'
]);
const statusOf = (value: unknown): KubeHelmStatus =>
  typeof value === 'string' && STATUSES.has(value) ? (value as KubeHelmStatus) : 'unknown';

function revisionOf(release: HelmRelease): KubeHelmRevision {
  const metadata = isRecord(release.chart.metadata) ? release.chart.metadata : {};
  return {
    revision: release.version,
    status: statusOf(release.info.status),
    chart: str(metadata.name),
    chartVersion: str(metadata.version),
    appVersion: str(metadata.appVersion),
    updated: str(release.info.last_deployed),
    description: str(release.info.description)
  };
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await fn(items[index]);
      }
    })
  );
  return out;
}

/** The decoded revisions of one release, oldest first. */
async function revisionsOf(
  http: KubeHttp,
  namespace: string,
  name: string
): Promise<HelmRelease[]> {
  // Listed in name order (v1, v10, v100, v2…), so the newest is not on the first page: read them all.
  const items: Obj[] = [];
  let token: string | undefined;
  do {
    const page = await http.json<{ metadata?: { continue?: string }; items?: Obj[] }>({
      path: `/api/v1/namespaces/${enc(namespace)}/secrets`,
      query: { labelSelector: `owner=helm,name=${name}`, limit: 100, continue: token }
    });
    items.push(...(page.items ?? []));
    token = page.metadata?.continue || undefined;
  } while (token && items.length < MAX_REVISIONS);
  const releases: HelmRelease[] = [];
  for (const item of items) {
    if (item.type !== RELEASE_TYPE) continue;
    const data = isRecord(item.data) ? item.data : {};
    try {
      releases.push({ ...decodeRelease(str(data.release)), namespace });
    } catch {
      // A revision this version cannot read is left out of the history, not fatal.
    }
  }
  return releases.filter(r => r.name === name).sort((a, b) => a.version - b.version);
}

// ── reading ──────────────────────────────────

/** Every release in the cluster (or one namespace): the latest revision of each. */
export async function listReleases(http: KubeHttp, namespace?: string): Promise<KubeHelmRelease[]> {
  if (namespace && !DNS.test(namespace)) throw new KubeApiError('That is not a namespace.');
  // Labels carry name, status and revision, so the list needs no payload; only the latest of each is decoded.
  const list = await http.json<{ items?: Obj[] }>({
    path: namespace ? `/api/v1/namespaces/${enc(namespace)}/secrets` : '/api/v1/secrets',
    query: { labelSelector: 'owner=helm', limit: 5000 },
    accept: METADATA_ACCEPT
  });
  const latest = new Map<
    string,
    { namespace: string; name: string; version: number; status: string }
  >();
  for (const item of list.items ?? []) {
    const metadata = isRecord(item.metadata) ? item.metadata : {};
    const labels = isRecord(metadata.labels) ? metadata.labels : {};
    const name = str(labels.name);
    const version = Number(labels.version);
    const ns = str(metadata.namespace) || namespace || '';
    if (!name || !Number.isInteger(version)) continue;
    const key = `${ns}/${name}`;
    const seen = latest.get(key);
    if (!seen || version > seen.version) {
      latest.set(key, { namespace: ns, name, version, status: str(labels.status) });
    }
  }
  const newest = [...latest.values()]
    .sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name))
    .slice(0, MAX_RELEASES);
  return mapLimit(newest, DECODE_CONCURRENCY, async entry => {
    const base: KubeHelmRelease = {
      name: entry.name,
      namespace: entry.namespace,
      revision: entry.version,
      status: statusOf(entry.status),
      chart: '',
      chartVersion: '',
      appVersion: '',
      updated: '',
      description: ''
    };
    try {
      const secret = await http.json<Obj>({
        path: `/api/v1/namespaces/${enc(entry.namespace)}/secrets/${enc(secretName(entry.name, entry.version))}`
      });
      const data = isRecord(secret.data) ? secret.data : {};
      return {
        ...base,
        ...revisionOf(decodeRelease(str(data.release))),
        name: entry.name,
        namespace: entry.namespace
      };
    } catch {
      return base;
    }
  });
}

function deepMerge(base: unknown, over: unknown): unknown {
  if (!isRecord(base) || !isRecord(over)) return over === undefined ? base : over;
  const out: Obj = { ...base };
  for (const [key, value] of Object.entries(over)) {
    out[key] = key in base ? deepMerge(base[key], value) : value;
  }
  return out;
}

const yamlOf = (value: unknown): string =>
  isRecord(value) && Object.keys(value).length === 0
    ? '{}\n'
    : stringify(value ?? {}, { lineWidth: 0 });

/** One release with its values, manifest, notes and history. `revision` shows an earlier one. */
export async function getRelease(
  http: KubeHttp,
  namespace: string,
  name: string,
  revision?: number
): Promise<KubeHelmReleaseDetail> {
  if (!DNS.test(namespace) || !DNS.test(name)) throw new KubeApiError('That is not a release.');
  const all = await revisionsOf(http, namespace, name);
  if (all.length === 0)
    throw new KubeApiError(`No Helm release ${name} in ${namespace}.`, 404, 'NotFound');
  const shown =
    revision === undefined ? all[all.length - 1] : all.find(r => r.version === revision);
  if (!shown)
    throw new KubeApiError(`Release ${name} has no revision ${revision}.`, 404, 'NotFound');
  const info = revisionOf(shown);
  return {
    ...info,
    name,
    namespace,
    notes: str(shown.info.notes),
    userValues: yamlOf(shown.config ?? {}),
    allValues: yamlOf(
      deepMerge(isRecord(shown.chart.values) ? shown.chart.values : {}, shown.config ?? {})
    ),
    manifest: str(shown.manifest),
    hooks: objects(shown.hooks).map(hook => ({
      name: str(hook.name),
      kind: str(hook.kind),
      events: Array.isArray(hook.events) ? hook.events.map(String) : []
    })),
    history: all.map(revisionOf).reverse()
  };
}

// ── rolling back ─────────────────────────────

export interface HelmWriteContext {
  http: KubeHttp;
  byKind(apiVersion: string, kind: string): Promise<KubeResourceInfo>;
}

interface Doc {
  info: KubeResourceInfo;
  namespace?: string;
  name: string;
  body: Obj;
}

const identity = (d: Doc) => `${d.info.group}/${d.info.kind}/${d.namespace ?? ''}/${d.name}`;
const nameOf = (d: Doc) => `${d.info.kind}/${d.namespace ? `${d.namespace}/` : ''}${d.name}`;

async function manifestDocs(
  ctx: HelmWriteContext,
  manifest: string,
  releaseNamespace: string,
  options: { skipUnknownKinds?: boolean } = {}
): Promise<Doc[]> {
  const docs: Doc[] = [];
  for (const document of parseAllDocuments(manifest)) {
    if (document.errors.length > 0) {
      throw new KubeApiError(
        `The release's manifest is not valid YAML: ${document.errors[0].message}`
      );
    }
    const body = document.toJS() as unknown;
    if (!isRecord(body)) continue;
    if (typeof body.apiVersion !== 'string' || typeof body.kind !== 'string') continue;
    const metadata = isRecord(body.metadata) ? { ...body.metadata } : {};
    const name = str(metadata.name);
    if (!name) continue;
    let info: KubeResourceInfo;
    try {
      info = await ctx.byKind(body.apiVersion, body.kind);
    } catch (err) {
      // A kind the cluster no longer knows (its CRD is gone) cannot have objects: for what is installed now, skip it.
      if (options.skipUnknownKinds && (err as KubeApiError).status === 404) continue;
      throw err;
    }
    // A cluster-wide object names no namespace, though a chart often writes one.
    const namespace = info.namespaced ? str(metadata.namespace) || releaseNamespace : undefined;
    if (namespace) metadata.namespace = namespace;
    else delete metadata.namespace;
    docs.push({ info, namespace, name, body: { ...body, metadata } });
  }
  return docs;
}

const keepsOnRemoval = (d: Doc): boolean => {
  const metadata = isRecord(d.body.metadata) ? d.body.metadata : {};
  const annotations = isRecord(metadata.annotations) ? metadata.annotations : {};
  return str(annotations['helm.sh/resource-policy']).toLowerCase() === 'keep';
};

/** Whether the object in the cluster carries `helm.sh/resource-policy: keep` (it may not be in the manifest). */
async function liveKeeps(http: KubeHttp, d: Doc): Promise<boolean> {
  try {
    const live = await http.json<Obj>({
      path: resourcePath(d.info, { namespace: d.namespace, name: d.name })
    });
    return keepsOnRemoval({ ...d, body: live });
  } catch {
    return false;
  }
}

async function applyDoc(http: KubeHttp, d: Doc, dryRun: boolean): Promise<void> {
  await http.json({
    method: 'PATCH',
    path: resourcePath(d.info, { namespace: d.namespace, name: d.name }),
    query: { fieldManager: FIELD_MANAGER, force: true, dryRun: dryRun ? 'All' : undefined },
    body: JSON.stringify(d.body),
    contentType: 'application/apply-patch+yaml'
  });
}

/**
 * Roll a release back as `helm rollback` does, without helm: apply the older revision's manifest, remove the
 * objects only the current revision has (those marked `helm.sh/resource-policy: keep` stay), and record a new
 * revision so `helm history` shows it. Hooks cannot be run from here, so a release with rollback hooks is
 * refused. Everything is checked with a server dry run before anything changes.
 */
export async function rollbackRelease(
  ctx: HelmWriteContext,
  action: { namespace: string; release: string; revision: number; dryRun: boolean }
): Promise<KubeWriteResult> {
  const { namespace, release: name, revision, dryRun } = action;
  if (!DNS.test(namespace) || !DNS.test(name) || !Number.isInteger(revision) || revision < 1) {
    throw new KubeApiError('Choose a release and a revision.');
  }
  const all = await revisionsOf(ctx.http, namespace, name);
  const current = all[all.length - 1];
  if (!current) throw new KubeApiError(`No Helm release ${name} in ${namespace}.`, 404, 'NotFound');
  const target = all.find(r => r.version === revision);
  if (!target)
    throw new KubeApiError(`Release ${name} has no revision ${revision}.`, 404, 'NotFound');
  if (target.version === current.version) {
    throw new KubeApiError('That is the current revision already.');
  }
  const currentStatus = statusOf(current.info.status);
  if (currentStatus === 'uninstalled') {
    throw new KubeApiError(`Release ${name} has been uninstalled and cannot be rolled back.`);
  }
  if (currentStatus.startsWith('pending') || currentStatus === 'uninstalling') {
    throw new KubeApiError(`Release ${name} is busy (${currentStatus}). Wait for it to finish.`);
  }
  for (const release of [target, current]) {
    const hooked = objects(release.hooks).find(
      hook =>
        Array.isArray(hook.events) &&
        hook.events.some(e => e === 'pre-rollback' || e === 'post-rollback')
    );
    if (hooked) {
      throw new KubeApiError(
        `Revision ${release.version} has rollback hooks (${str(hooked.name)}), which only helm can run. Use \`helm rollback ${name} ${revision}\`.`
      );
    }
  }

  const wanted = await manifestDocs(ctx, str(target.manifest), namespace);
  const now = await manifestDocs(ctx, str(current.manifest), namespace, { skipUnknownKinds: true });
  const wantedIds = new Set(wanted.map(identity));
  const gone = now.filter(d => !wantedIds.has(identity(d)));
  // Kept by the manifest, or by someone annotating the live object (the manifest does not know).
  const removed: Doc[] = [];
  const kept: Doc[] = [];
  for (const doc of gone) {
    if (keepsOnRemoval(doc) || (await liveKeeps(ctx.http, doc))) kept.push(doc);
    else removed.push(doc);
  }

  // The server says whether it would accept all of it before any of it is sent for real.
  for (const doc of wanted) {
    try {
      await applyDoc(ctx.http, doc, true);
    } catch (err) {
      throw new KubeApiError(
        `${nameOf(doc)} would not be accepted, so nothing was changed: ${errorMessage(err)}`,
        (err as KubeApiError).status,
        (err as KubeApiError).reason
      );
    }
  }
  // And whether it would be allowed to remove what must go: a forbidden delete is found now, not half way.
  for (const doc of removed) {
    try {
      await ctx.http.json({
        method: 'DELETE',
        path: resourcePath(doc.info, { namespace: doc.namespace, name: doc.name }),
        query: { dryRun: 'All', propagationPolicy: 'Background' }
      });
    } catch (err) {
      if ((err as KubeApiError).status === 404) continue;
      throw new KubeApiError(
        `${nameOf(doc)} could not be removed, so nothing was changed: ${errorMessage(err)}`,
        (err as KubeApiError).status,
        (err as KubeApiError).reason
      );
    }
  }
  const details = [
    ...wanted.map(d => `apply ${nameOf(d)}`),
    ...removed.map(d => `delete ${nameOf(d)}`),
    ...kept.map(d => `keep ${nameOf(d)} (resource-policy: keep)`)
  ];
  const next = current.version + 1;
  if (dryRun) {
    return {
      summary: `Rolling ${name} back to revision ${revision} would apply ${wanted.length}, delete ${removed.length} and keep ${kept.length} objects.`,
      details
    };
  }

  for (const doc of wanted) {
    try {
      await applyDoc(ctx.http, doc, false);
    } catch (err) {
      throw new KubeApiError(
        `${nameOf(doc)}: ${errorMessage(err)}. Some objects were already applied; run \`helm rollback ${name} ${revision}\` or fix and retry.`,
        (err as KubeApiError).status
      );
    }
  }
  for (const doc of removed) {
    try {
      await ctx.http.json({
        method: 'DELETE',
        path: resourcePath(doc.info, { namespace: doc.namespace, name: doc.name }),
        query: { propagationPolicy: 'Background' }
      });
    } catch (err) {
      if ((err as KubeApiError).status !== 404) throw err;
    }
  }

  // The record: the target's release as a new revision, deployed now; the one it replaces is superseded.
  const stamp = new Date().toISOString();
  const record: HelmRelease = {
    ...target,
    version: next,
    info: {
      ...target.info,
      first_deployed: current.info.first_deployed ?? target.info.first_deployed,
      last_deployed: stamp,
      status: 'deployed',
      description: `Rollback to ${revision}`,
      notes: target.info.notes
    }
  };
  const labels = (status: string, version: number) => ({
    name,
    owner: 'helm',
    status,
    version: String(version),
    modifiedAt: String(Math.floor(Date.now() / 1000))
  });
  const secretsPath = `/api/v1/namespaces/${enc(namespace)}/secrets`;
  await ctx.http.json({
    method: 'POST',
    path: secretsPath,
    body: {
      apiVersion: 'v1',
      kind: 'Secret',
      type: RELEASE_TYPE,
      metadata: { name: secretName(name, next), namespace, labels: labels('deployed', next) },
      data: { release: encodeRelease(record) }
    }
  });
  const superseded: HelmRelease = { ...current, info: { ...current.info, status: 'superseded' } };
  await ctx.http.json({
    method: 'PATCH',
    path: `${secretsPath}/${enc(secretName(name, current.version))}`,
    body: {
      metadata: { labels: { status: 'superseded' } },
      data: { release: encodeRelease(superseded) }
    },
    contentType: 'application/merge-patch+json'
  });
  return {
    summary: `Rolled ${name} back to revision ${revision} (now revision ${next}): ${wanted.length} applied, ${removed.length} deleted, ${kept.length} kept.`,
    details
  };
}
