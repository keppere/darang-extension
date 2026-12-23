import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import type { TabPayloads } from '@host/renderer/tabKinds';
import type { KubeObjectView, KubeResourceKey, KubeToolArgs, KubeToolId } from './kubeTabModel';

// Tabs saved by a version before Kubernetes tabs were an extension's: an `isKube…Tab` flag beside the tab's own fields.
// A saved record is read back from disk or from another device, so every field is checked and copied, never cast: a
// record that does not fit stays unrestorable instead of reaching a view.

type Raw = Readonly<Record<string, unknown>>;

const KUBE_TOOLS: readonly KubeToolId[] = [
  'rbac',
  'forwards',
  'helm',
  'create',
  'kubectl',
  'multi-list',
  'compare',
  'merged-logs',
  'applications',
  'application',
  'terminal'
];
/** Tools that are a live session: never saved, so a record of one is not brought back either. */
export const SESSION_TOOLS: ReadonlySet<KubeToolId> = new Set(['kubectl', 'terminal']);
const KUBE_VIEWS: readonly KubeObjectView[] = ['overview', 'form', 'yaml', 'events'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** The saved cluster of a record that carries `flag`, or undefined when it is not that kind's. */
function clusterOf(raw: Raw, flag: string): string | undefined {
  return raw[flag] === true ? nonEmpty(raw.kubeClusterId) : undefined;
}

/** An object reference rebuilt from its parts: name, resource and version must be there, the rest is optional. */
function objectRefOf(value: unknown): KubeObjectRef | undefined {
  if (!isRecord(value)) return undefined;
  const name = nonEmpty(value.name);
  const resource = nonEmpty(value.resource);
  const version = nonEmpty(value.version);
  const group = str(value.group);
  if (!name || !resource || !version || group === undefined) return undefined;
  const optional = (key: 'kind' | 'namespace' | 'uid') => {
    const field = str(value[key]);
    return field === undefined ? {} : { [key]: field };
  };
  return {
    group,
    version,
    resource,
    name,
    ...optional('kind'),
    ...optional('namespace'),
    ...optional('uid')
  };
}

function resourceKeyOf(value: unknown): KubeResourceKey | undefined {
  if (!isRecord(value)) return undefined;
  const group = str(value.group);
  const version = nonEmpty(value.version);
  const resource = nonEmpty(value.resource);
  return group === undefined || !version || !resource ? undefined : { group, version, resource };
}

/** The fields of a tool's arguments that have the right shape; the others are dropped. */
function toolArgsOf(value: unknown): KubeToolArgs | undefined {
  if (!isRecord(value)) return undefined;
  const args: KubeToolArgs = {};
  for (const key of ['key', 'runCommand', 'namespace', 'template'] as const) {
    const field = str(value[key]);
    if (field !== undefined) args[key] = field;
  }
  const resource = resourceKeyOf(value.resource);
  if (resource) args.resource = resource;
  if (Array.isArray(value.clusterIds) && value.clusterIds.every(id => typeof id === 'string')) {
    args.clusterIds = value.clusterIds;
  }
  const ref = objectRefOf(value.ref);
  if (ref) args.ref = ref;
  if (isRecord(value.other)) {
    const clusterId = nonEmpty(value.other.clusterId);
    const otherRef = objectRefOf(value.other.ref);
    if (clusterId && otherRef) args.other = { clusterId, ref: otherRef };
  }
  if (isRecord(value.application)) {
    const namespace = str(value.application.namespace);
    const instance = str(value.application.instance);
    const labelSelector = str(value.application.labelSelector);
    if (namespace !== undefined && instance !== undefined) {
      args.application = { namespace, instance, ...(labelSelector ? { labelSelector } : {}) };
    }
  }
  if (isRecord(value.release)) {
    const namespace = str(value.release.namespace);
    const name = str(value.release.name);
    if (namespace !== undefined && name !== undefined) args.release = { namespace, name };
  }
  if (isRecord(value.selector)) {
    const namespace = str(value.selector.namespace);
    const labelSelector = str(value.selector.labelSelector);
    const label = str(value.selector.label);
    if (namespace !== undefined && labelSelector !== undefined && label !== undefined) {
      args.selector = { namespace, labelSelector, label };
    }
  }
  return Object.keys(args).length > 0 ? args : undefined;
}

export function migrateOverview(raw: Raw): TabPayloads['kube-overview'] | undefined {
  const clusterId = clusterOf(raw, 'isKubeOverviewTab');
  return clusterId === undefined ? undefined : { clusterId };
}

export function migrateList(raw: Raw): TabPayloads['kube-list'] | undefined {
  const clusterId = clusterOf(raw, 'isKubeListTab');
  const resource = resourceKeyOf(raw.kubeResource);
  return clusterId === undefined || !resource ? undefined : { clusterId, resource };
}

export function migrateObject(raw: Raw): TabPayloads['kube-object'] | undefined {
  const clusterId = clusterOf(raw, 'isKubeObjectTab');
  const object = objectRefOf(raw.kubeObject);
  if (clusterId === undefined || !object) return undefined;
  const view = KUBE_VIEWS.find(v => v === raw.kubeView);
  return { clusterId, object, ...(view ? { view } : {}) };
}

export function migrateLogs(raw: Raw): TabPayloads['kube-logs'] | undefined {
  const clusterId = clusterOf(raw, 'isKubeLogsTab');
  const pod = objectRefOf(raw.kubeObject);
  if (clusterId === undefined || !pod) return undefined;
  const container = str(raw.kubeContainer);
  return { clusterId, pod, ...(container !== undefined ? { container } : {}) };
}

export function migrateTool(raw: Raw): TabPayloads['kube-tool'] | undefined {
  const clusterId = clusterOf(raw, 'isKubeToolTab');
  const tool = KUBE_TOOLS.find(t => t === raw.kubeTool);
  if (clusterId === undefined || !tool || SESSION_TOOLS.has(tool)) return undefined;
  const args = toolArgsOf(raw.kubeToolArgs);
  return { clusterId, tool, ...(args ? { args } : {}) };
}
