import type { KubeGridColumn } from './components/KubeGrid';
import type { KubeLinkTarget, KubeObject } from './columns';
import {
  computeContainerReady,
  computePodRestarts,
  computePodStatus
} from './columns/workloads.helpers';
import type { KubeObjectRef, KubeResourceInfo } from '@ext/kubernetes/shared/types';
import { labelSelectorOf } from '@ext/kubernetes/shared/kubeSelector';

export interface RelatedListSpec {
  /** Section title shown above the table, e.g. "Revisions", "Pods", "Endpoints". Live count is appended by component. */
  title: string;
  /** The target resource key for listing and watching. */
  key: Pick<KubeResourceInfo, 'group' | 'version' | 'resource'>;
  /** Target namespace: string, or undefined for cluster-wide. */
  namespace?: string;
  /** Server-side label selector filter. */
  labelSelector?: string;
  /** Server-side field selector filter. */
  fieldSelector?: string;
  /** Client-side filter to refine the listed objects. */
  filter?: (object: Record<string, unknown>, ref: KubeObjectRef) => boolean;
  /** Optional comparator to sort rows before displaying (e.g. Revisions newest first). */
  sort?: (a: Record<string, unknown>, b: Record<string, unknown>) => number;
  /** Table columns passed to KubeGrid. */
  columns: KubeGridColumn[];
  /** Pure builder that transforms an item's raw object and ref into a grid row. */
  row: (object: Record<string, unknown>, ref: KubeObjectRef) => Record<string, unknown>;
  /** Index-aligned link targets for cells in the row. */
  link?: (
    object: Record<string, unknown>,
    ref: KubeObjectRef,
    column: string
  ) => KubeLinkTarget | undefined;
  /** Row key getter for identity preservation across live updates. */
  rowKey?: (object: Record<string, unknown>, ref: KubeObjectRef) => string;
}

// ── Column Definitions ─────────────────────────────────────────────

export const POD_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Ready', kind: 'text' },
  { name: 'Status', kind: 'status' },
  { name: 'Restarts', kind: 'number' },
  { name: 'Node', kind: 'link' },
  { name: 'Age', kind: 'age' }
];

export const NODE_POD_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Namespace', kind: 'link' },
  { name: 'Ready', kind: 'text' },
  { name: 'Status', kind: 'status' },
  { name: 'Restarts', kind: 'number' },
  { name: 'Age', kind: 'age' }
];

export const CLUSTER_POD_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Namespace', kind: 'link' },
  { name: 'Ready', kind: 'text' },
  { name: 'Status', kind: 'status' },
  { name: 'Restarts', kind: 'number' },
  { name: 'Node', kind: 'link' },
  { name: 'Age', kind: 'age' }
];

export const REVISION_COLUMNS: KubeGridColumn[] = [
  { name: 'Revision', kind: 'number' },
  { name: 'Name', kind: 'link' },
  { name: 'Ready', kind: 'text' },
  { name: 'Images', kind: 'text' },
  { name: 'Age', kind: 'age' }
];

export const JOB_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Completions', kind: 'text' },
  { name: 'Status', kind: 'status' },
  { name: 'Age', kind: 'age' }
];

export const ENDPOINT_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'text' },
  { name: 'Endpoints', kind: 'text' },
  { name: 'Ports', kind: 'text' }
];

export const PV_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Capacity', kind: 'text' },
  { name: 'Access Modes', kind: 'text' },
  { name: 'Reclaim Policy', kind: 'text' },
  { name: 'Status', kind: 'status' },
  { name: 'Claim', kind: 'link' },
  { name: 'Age', kind: 'age' }
];

export const PVC_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Namespace', kind: 'link' },
  { name: 'Status', kind: 'status' },
  { name: 'Capacity', kind: 'text' },
  { name: 'Age', kind: 'age' }
];

export const QUOTA_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Age', kind: 'age' }
];

export const LIMIT_RANGE_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Age', kind: 'age' }
];

export const INGRESS_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Namespace', kind: 'link' },
  { name: 'Rules', kind: 'text' },
  { name: 'Age', kind: 'age' }
];

// ── Row Builders ───────────────────────────────────────────────────

export function buildPodRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const spec = (obj.spec as Record<string, unknown> | undefined) || {};
  const creationTimestamp = meta.creationTimestamp ? String(meta.creationTimestamp) : '';
  const nodeName = typeof spec.nodeName === 'string' ? spec.nodeName : undefined;

  return {
    Name: ref.name,
    Namespace: ref.namespace ?? '—',
    Ready: computeContainerReady(obj as KubeObject),
    Status: computePodStatus(obj as KubeObject),
    Restarts: computePodRestarts(obj as KubeObject),
    Node: nodeName ?? '—',
    Age: creationTimestamp
  };
}

export function buildPodLink(
  obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return {
      kind: ref.kind ?? 'Pod',
      name: ref.name,
      namespace: ref.namespace,
      ref
    };
  }
  if (column === 'Namespace' && ref.namespace) {
    return {
      kind: 'Namespace',
      name: ref.namespace
    };
  }
  if (column === 'Node') {
    const spec = (obj.spec as Record<string, unknown> | undefined) || {};
    if (typeof spec.nodeName === 'string' && spec.nodeName) {
      return {
        kind: 'Node',
        name: spec.nodeName
      };
    }
  }
  return undefined;
}

export function parseRevisionNumber(obj: Record<string, unknown>): number {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const annotations = (meta.annotations as Record<string, string> | undefined) || {};
  const revStr = annotations['deployment.kubernetes.io/revision'] || '1';
  return parseInt(revStr, 10) || 1;
}

export function buildRevisionRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const spec = (obj.spec as Record<string, unknown> | undefined) || {};
  const status = (obj.status as Record<string, unknown> | undefined) || {};

  const revision = parseRevisionNumber(obj);
  const ready = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
  const replicas = typeof spec.replicas === 'number' ? spec.replicas : 0;

  const templateSpec =
    ((spec.template as Record<string, unknown> | undefined)?.spec as
      Record<string, unknown> | undefined) || {};
  const containers = Array.isArray(templateSpec.containers)
    ? (templateSpec.containers as Array<{ image?: string }>)
    : [];
  const images = containers
    .map(c => c.image)
    .filter(Boolean)
    .join(', ');

  return {
    Revision: revision,
    Name: ref.name,
    Ready: `${ready}/${replicas}`,
    Images: images || '—',
    Age: meta.creationTimestamp ? String(meta.creationTimestamp) : ''
  };
}

export function buildRevisionLink(
  _obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return {
      kind: 'ReplicaSet',
      name: ref.name,
      namespace: ref.namespace,
      ref
    };
  }
  return undefined;
}

export function buildJobRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const spec = (obj.spec as Record<string, unknown> | undefined) || {};
  const status = (obj.status as Record<string, unknown> | undefined) || {};

  const succeeded = typeof status.succeeded === 'number' ? status.succeeded : 0;
  const desired = typeof spec.completions === 'number' ? spec.completions : 1;
  const failed = typeof status.failed === 'number' ? status.failed : 0;
  const conditions = Array.isArray(status.conditions)
    ? (status.conditions as Array<{ type?: string; status?: string }>)
    : [];
  const condText = conditions
    .filter(c => c && c.status === 'True')
    .map(c => c.type)
    .filter(Boolean)
    .join(', ');

  const jobStatus = condText || (succeeded > 0 ? 'Complete' : failed > 0 ? 'Failed' : 'Running');

  return {
    Name: ref.name,
    Completions: `${succeeded}/${desired}`,
    Status: jobStatus,
    Age: meta.creationTimestamp ? String(meta.creationTimestamp) : ''
  };
}

export function buildJobLink(
  _obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return {
      kind: 'Job',
      name: ref.name,
      namespace: ref.namespace,
      ref
    };
  }
  return undefined;
}

export function buildEndpointRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const subsets = Array.isArray(obj.subsets)
    ? (obj.subsets as Array<{
        addresses?: Array<{ ip?: string }>;
        ports?: Array<{ port?: number; protocol?: string }>;
      }>)
    : [];
  const ips = subsets.flatMap(s => (s.addresses ?? []).map(a => a.ip).filter(Boolean));
  const ports = subsets.flatMap(s => (s.ports ?? []).map(p => `${p.port}/${p.protocol ?? 'TCP'}`));
  return {
    Name: String(meta.name ?? ref.name),
    Endpoints: ips.length > 0 ? ips.join(', ') : '—',
    Ports: ports.length > 0 ? ports.join(', ') : '—'
  };
}

export function buildPvRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const spec = (obj.spec as Record<string, unknown> | undefined) || {};
  const status = (obj.status as Record<string, unknown> | undefined) || {};
  const capacity = (spec.capacity as { storage?: string } | undefined)?.storage ?? '—';
  const accessModes = Array.isArray(spec.accessModes)
    ? (spec.accessModes as string[]).join(', ')
    : '—';
  const reclaimPolicy = typeof spec.reclaimPolicy === 'string' ? spec.reclaimPolicy : '—';
  const claimRef = spec.claimRef as { name?: string } | undefined;

  return {
    Name: ref.name,
    Capacity: capacity,
    'Access Modes': accessModes,
    'Reclaim Policy': reclaimPolicy,
    Status: typeof status.phase === 'string' ? status.phase : '—',
    Claim: claimRef?.name ?? '—',
    Age: meta.creationTimestamp ? String(meta.creationTimestamp) : ''
  };
}

export function buildPvLink(
  obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return { kind: 'PersistentVolume', name: ref.name, ref };
  }
  if (column === 'Claim') {
    const spec = (obj.spec as Record<string, unknown> | undefined) || {};
    const claimRef = spec.claimRef as { name?: string; namespace?: string } | undefined;
    if (claimRef?.name) {
      return {
        kind: 'PersistentVolumeClaim',
        name: claimRef.name,
        namespace: claimRef.namespace
      };
    }
  }
  return undefined;
}

export function buildPvcRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const spec = (obj.spec as Record<string, unknown> | undefined) || {};
  const status = (obj.status as Record<string, unknown> | undefined) || {};
  const statusCap = (status.capacity as { storage?: string } | undefined)?.storage;
  const requests = (
    (spec.resources as Record<string, unknown> | undefined)?.requests as
      { storage?: string } | undefined
  )?.storage;

  return {
    Name: ref.name,
    Namespace: ref.namespace ?? '—',
    Status: typeof status.phase === 'string' ? status.phase : '—',
    Capacity: statusCap ?? requests ?? '—',
    Age: meta.creationTimestamp ? String(meta.creationTimestamp) : ''
  };
}

export function buildPvcLink(
  _obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return { kind: 'PersistentVolumeClaim', name: ref.name, namespace: ref.namespace, ref };
  }
  if (column === 'Namespace' && ref.namespace) {
    return { kind: 'Namespace', name: ref.namespace };
  }
  return undefined;
}

export function buildNamedAgeRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  return {
    Name: ref.name,
    Age: meta.creationTimestamp ? String(meta.creationTimestamp) : ''
  };
}

export function buildQuotaLink(
  _obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return { kind: 'ResourceQuota', name: ref.name, namespace: ref.namespace, ref };
  }
  return undefined;
}

export function buildLimitRangeLink(
  _obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return { kind: 'LimitRange', name: ref.name, namespace: ref.namespace, ref };
  }
  return undefined;
}

export function buildIngressRow(
  obj: Record<string, unknown>,
  ref: KubeObjectRef
): Record<string, unknown> {
  const meta = (obj.metadata as Record<string, unknown> | undefined) || {};
  const spec = (obj.spec as Record<string, unknown> | undefined) || {};
  const rules = Array.isArray(spec.rules) ? (spec.rules as Array<{ host?: string }>) : [];
  const hosts = rules.map(r => r.host || '*').filter(Boolean);

  return {
    Name: ref.name,
    Namespace: ref.namespace ?? '—',
    Rules: hosts.length > 0 ? hosts.join(', ') : '—',
    Age: meta.creationTimestamp ? String(meta.creationTimestamp) : ''
  };
}

export function buildIngressLink(
  _obj: Record<string, unknown>,
  ref: KubeObjectRef,
  column: string
): KubeLinkTarget | undefined {
  if (column === 'Name') {
    return { kind: 'Ingress', name: ref.name, namespace: ref.namespace, ref };
  }
  if (column === 'Namespace' && ref.namespace) {
    return { kind: 'Namespace', name: ref.namespace };
  }
  return undefined;
}

// ── Helpers ────────────────────────────────────────────────────────

function isOwnedByKind(
  item: Record<string, unknown>,
  kind: string,
  name: string,
  uid?: string
): boolean {
  const meta = item.metadata as Record<string, unknown> | undefined;
  const owners = Array.isArray(meta?.ownerReferences)
    ? (meta!.ownerReferences as Array<{ kind?: string; name?: string; uid?: string }>)
    : [];
  return owners.some(o => o.kind === kind && (uid ? o.uid === uid : o.name === name));
}

// ── Registry ───────────────────────────────────────────────────────

/**
 * Pure registry function returning the related list specifications for an object.
 * Returns an empty array if the kind has no related lists.
 */
export function relatedListsFor(
  ref: KubeObjectRef,
  object?: Record<string, unknown> | null
): RelatedListSpec[] {
  const kind = ref.kind ?? '';
  const fullObj = object ? { kind, ...object } : null;
  const meta = (object?.metadata as Record<string, unknown> | undefined) || {};
  const uid = typeof meta.uid === 'string' ? meta.uid : undefined;
  const selector = labelSelectorOf(fullObj);

  switch (kind) {
    case 'Deployment': {
      return [
        {
          title: 'Revisions',
          key: { group: 'apps', version: 'v1', resource: 'replicasets' },
          namespace: ref.namespace,
          labelSelector: selector,
          filter: item => isOwnedByKind(item, 'Deployment', ref.name, uid),
          sort: (a, b) => parseRevisionNumber(b) - parseRevisionNumber(a),
          columns: REVISION_COLUMNS,
          row: buildRevisionRow,
          link: buildRevisionLink
        },
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: selector,
          filter: item => {
            const itemMeta = item.metadata as Record<string, unknown> | undefined;
            const owners = Array.isArray(itemMeta?.ownerReferences)
              ? (itemMeta!.ownerReferences as Array<{ kind?: string; name?: string }>)
              : [];
            if (owners.length > 0) {
              return owners.some(
                o =>
                  o.kind === 'ReplicaSet' &&
                  (o.name === ref.name || o.name?.startsWith(`${ref.name}-`))
              );
            }
            return true;
          },
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];
    }

    case 'StatefulSet':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: selector,
          filter: item => isOwnedByKind(item, 'StatefulSet', ref.name, uid),
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'DaemonSet':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: selector,
          filter: item => isOwnedByKind(item, 'DaemonSet', ref.name, uid),
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'ReplicaSet':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: selector,
          filter: item => isOwnedByKind(item, 'ReplicaSet', ref.name, uid),
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'Job':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: selector,
          filter: item => {
            const itemMeta = item.metadata as Record<string, unknown> | undefined;
            const labels = (itemMeta?.labels as Record<string, string> | undefined) || {};
            return isOwnedByKind(item, 'Job', ref.name, uid) || labels['job-name'] === ref.name;
          },
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'CronJob':
      return [
        {
          title: 'Jobs',
          key: { group: 'batch', version: 'v1', resource: 'jobs' },
          namespace: ref.namespace,
          filter: item => isOwnedByKind(item, 'CronJob', ref.name, uid),
          columns: JOB_COLUMNS,
          row: buildJobRow,
          link: buildJobLink
        }
      ];

    case 'Node':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          fieldSelector: `spec.nodeName=${ref.name}`,
          filter: item => (item.spec as Record<string, unknown> | undefined)?.nodeName === ref.name,
          columns: NODE_POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'Service': {
      const lists: RelatedListSpec[] = [
        {
          title: 'Endpoints',
          key: { group: '', version: 'v1', resource: 'endpoints' },
          namespace: ref.namespace,
          fieldSelector: `metadata.name=${ref.name}`,
          filter: item => (item.metadata as Record<string, unknown> | undefined)?.name === ref.name,
          columns: ENDPOINT_COLUMNS,
          row: buildEndpointRow
        }
      ];
      if (selector) {
        lists.push({
          title: 'Matching Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: selector,
          filter: item => {
            const svcSpec = (object?.spec as Record<string, unknown> | undefined) || {};
            const sel = (svcSpec.selector as Record<string, string> | undefined) || {};
            const selEntries = Object.entries(sel);
            if (selEntries.length === 0) return true;
            const itemLabels =
              (item.metadata as { labels?: Record<string, string> } | undefined)?.labels || {};
            return selEntries.every(([k, v]) => itemLabels[k] === String(v));
          },
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        });
      }
      return lists;
    }

    case 'PersistentVolumeClaim':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          filter: item => {
            const spec = item.spec as Record<string, unknown> | undefined;
            const vols = Array.isArray(spec?.volumes)
              ? (spec!.volumes as Array<{
                  persistentVolumeClaim?: { claimName?: string };
                }>)
              : [];
            return vols.some(v => v.persistentVolumeClaim?.claimName === ref.name);
          },
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'StorageClass':
      return [
        {
          title: 'Persistent Volumes',
          key: { group: '', version: 'v1', resource: 'persistentvolumes' },
          filter: item =>
            (item.spec as Record<string, unknown> | undefined)?.storageClassName === ref.name,
          columns: PV_COLUMNS,
          row: buildPvRow,
          link: buildPvLink
        },
        {
          title: 'Persistent Volume Claims',
          key: { group: '', version: 'v1', resource: 'persistentvolumeclaims' },
          filter: item =>
            (item.spec as Record<string, unknown> | undefined)?.storageClassName === ref.name,
          columns: PVC_COLUMNS,
          row: buildPvcRow,
          link: buildPvcLink
        }
      ];

    case 'Namespace': {
      const ns = ref.name;
      return [
        {
          title: 'Resource Quotas',
          key: { group: '', version: 'v1', resource: 'resourcequotas' },
          namespace: ns,
          columns: QUOTA_COLUMNS,
          row: buildNamedAgeRow,
          link: buildQuotaLink
        },
        {
          title: 'Limit Ranges',
          key: { group: '', version: 'v1', resource: 'limitranges' },
          namespace: ns,
          columns: LIMIT_RANGE_COLUMNS,
          row: buildNamedAgeRow,
          link: buildLimitRangeLink
        },
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ns,
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];
    }

    case 'IngressClass':
      return [
        {
          title: 'Ingresses',
          key: { group: 'networking.k8s.io', version: 'v1', resource: 'ingresses' },
          filter: item => {
            const itemSpec = item.spec as Record<string, unknown> | undefined;
            const itemMeta = item.metadata as Record<string, unknown> | undefined;
            const annotations = (itemMeta?.annotations as Record<string, string> | undefined) || {};
            return (
              itemSpec?.ingressClassName === ref.name ||
              annotations['kubernetes.io/ingress.class'] === ref.name
            );
          },
          columns: INGRESS_COLUMNS,
          row: buildIngressRow,
          link: buildIngressLink
        }
      ];

    case 'NetworkPolicy': {
      const spec = object?.spec as Record<string, unknown> | undefined;
      const npSelector = labelSelectorOf({
        kind: 'NetworkPolicy',
        spec: { selector: spec?.podSelector }
      });
      return [
        {
          title: 'Matching Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: npSelector,
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];
    }

    case 'PodDisruptionBudget':
      return [
        {
          title: 'Matching Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ref.namespace,
          labelSelector: selector,
          columns: POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'PriorityClass':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          filter: item =>
            (item.spec as Record<string, unknown> | undefined)?.priorityClassName === ref.name,
          columns: CLUSTER_POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    case 'RuntimeClass':
      return [
        {
          title: 'Pods',
          key: { group: '', version: 'v1', resource: 'pods' },
          filter: item =>
            (item.spec as Record<string, unknown> | undefined)?.runtimeClassName === ref.name,
          columns: CLUSTER_POD_COLUMNS,
          row: buildPodRow,
          link: buildPodLink
        }
      ];

    default:
      return [];
  }
}
