// ──────────────────────────────────────────────
// How a cluster's resources are grouped in the tree.
//
// Discovery says what a cluster serves; this says where each kind sits. The groups are the ones
// people already know from the Kubernetes docs and web consoles. Anything not named here is a custom
// resource or an add-on, and goes under "Custom resources" rather than being hidden.
// ──────────────────────────────────────────────

import type { KubeResourceInfo } from '@ext/kubernetes/shared/types';

/**
 * `top` are the kinds that sit at the top level of the tree (Nodes, Namespaces, Events), `cluster` is what is left of the
 * cluster's own kinds, listed last as "Other".
 */
export type KubeResourceGroupId =
  'top' | 'workloads' | 'config' | 'network' | 'storage' | 'access' | 'custom' | 'cluster';

/** The order the data is sorted in; the tree draws its own layout (`kubeTree.tsx`). */
export const KUBE_GROUP_ORDER: readonly KubeResourceGroupId[] = [
  'top',
  'workloads',
  'config',
  'network',
  'storage',
  'access',
  'custom',
  'cluster'
];

export const KUBE_GROUP_LABELS: Record<KubeResourceGroupId, string> = {
  top: 'Cluster',
  workloads: 'Workloads',
  config: 'Config',
  network: 'Network',
  storage: 'Storage',
  access: 'Access Control',
  custom: 'Custom Resources',
  cluster: 'Other'
};

/**
 * `group/resource` (`''` group written as `core`) → where it sits. Order within a group follows this list, which is
 * The Resources tree: the kinds with a place first, in this order, then the ones only the API serves.
 */
const PLACEMENT: Array<[string, KubeResourceGroupId]> = [
  ['core/nodes', 'top'],
  ['core/namespaces', 'top'],
  ['core/events', 'top'],
  ['events.k8s.io/events', 'top'],

  ['core/pods', 'workloads'],
  ['apps/deployments', 'workloads'],
  ['apps/daemonsets', 'workloads'],
  ['apps/statefulsets', 'workloads'],
  ['apps/replicasets', 'workloads'],
  ['batch/jobs', 'workloads'],
  ['batch/cronjobs', 'workloads'],
  ['core/replicationcontrollers', 'workloads'],
  ['apps/controllerrevisions', 'workloads'],
  ['core/podtemplates', 'workloads'],

  ['core/configmaps', 'config'],
  ['core/secrets', 'config'],
  ['core/resourcequotas', 'config'],
  ['core/limitranges', 'config'],
  ['autoscaling/horizontalpodautoscalers', 'config'],
  ['policy/poddisruptionbudgets', 'config'],
  ['scheduling.k8s.io/priorityclasses', 'config'],
  ['node.k8s.io/runtimeclasses', 'config'],
  ['coordination.k8s.io/leases', 'config'],
  ['admissionregistration.k8s.io/mutatingwebhookconfigurations', 'config'],
  ['admissionregistration.k8s.io/validatingwebhookconfigurations', 'config'],
  ['admissionregistration.k8s.io/validatingadmissionpolicies', 'config'],
  ['admissionregistration.k8s.io/validatingadmissionpolicybindings', 'config'],

  ['core/services', 'network'],
  ['discovery.k8s.io/endpointslices', 'network'],
  ['core/endpoints', 'network'],
  ['networking.k8s.io/ingresses', 'network'],
  ['networking.k8s.io/ingressclasses', 'network'],
  ['networking.k8s.io/networkpolicies', 'network'],

  ['core/persistentvolumeclaims', 'storage'],
  ['core/persistentvolumes', 'storage'],
  ['storage.k8s.io/storageclasses', 'storage'],
  ['storage.k8s.io/volumeattachments', 'storage'],
  ['storage.k8s.io/csidrivers', 'storage'],
  ['storage.k8s.io/csinodes', 'storage'],
  ['storage.k8s.io/csistoragecapacities', 'storage'],
  ['storage.k8s.io/volumeattributesclasses', 'storage'],

  ['core/serviceaccounts', 'access'],
  ['rbac.authorization.k8s.io/clusterroles', 'access'],
  ['rbac.authorization.k8s.io/roles', 'access'],
  ['rbac.authorization.k8s.io/clusterrolebindings', 'access'],
  ['rbac.authorization.k8s.io/rolebindings', 'access'],
  ['certificates.k8s.io/certificatesigningrequests', 'access'],

  // The definitions come first in Custom Resources, ahead of the kinds they define.
  ['apiextensions.k8s.io/customresourcedefinitions', 'custom'],

  ['apiregistration.k8s.io/apiservices', 'cluster'],
  ['core/componentstatuses', 'cluster'],
  ['flowcontrol.apiserver.k8s.io/flowschemas', 'cluster'],
  ['flowcontrol.apiserver.k8s.io/prioritylevelconfigurations', 'cluster']
];

const KEY = (info: Pick<KubeResourceInfo, 'group' | 'resource'>) =>
  `${info.group || 'core'}/${info.resource}`;
const PLACE = new Map(PLACEMENT.map(([key, group], index) => [key, { group, index }]));

/** Which tree group a resource belongs to. Unknown kinds are custom resources. */
export function kubeGroupOf(
  info: Pick<KubeResourceInfo, 'group' | 'resource'>
): KubeResourceGroupId {
  return PLACE.get(KEY(info))?.group ?? 'custom';
}

/**
 * Resources worth a row in the tree, sorted by group then by the order above (custom ones by name).
 * Excludes what cannot be listed (`tokenreviews`, `bindings`…) and the older duplicate of `events`.
 */
export function browsableResources(all: readonly KubeResourceInfo[]): KubeResourceInfo[] {
  return all
    .filter(r => r.verbs.includes('list'))
    .filter(
      r =>
        !(r.group === 'events.k8s.io' && all.some(o => o.group === '' && o.resource === 'events'))
    )
    .sort((a, b) => {
      const ga = KUBE_GROUP_ORDER.indexOf(kubeGroupOf(a));
      const gb = KUBE_GROUP_ORDER.indexOf(kubeGroupOf(b));
      if (ga !== gb) return ga - gb;
      const ia = PLACE.get(KEY(a))?.index ?? Number.MAX_SAFE_INTEGER;
      const ib = PLACE.get(KEY(b))?.index ?? Number.MAX_SAFE_INTEGER;
      return ia !== ib ? ia - ib : KEY(a).localeCompare(KEY(b));
    });
}

/** `deployments.apps`, as `kubectl` names a resource that is not in the core group. */
export function kubeResourceLabel(info: Pick<KubeResourceInfo, 'group' | 'resource'>): string {
  return info.group ? `${info.resource}.${info.group}` : info.resource;
}

/** Kinds that have a replica count to set, as `group/resource`. */
export const KUBE_SCALABLE: ReadonlySet<string> = new Set([
  'apps/deployments',
  'apps/statefulsets',
  'apps/replicasets',
  '/replicationcontrollers'
]);

/** Kinds that can be rolled again, as `group/resource`. */
export const KUBE_RESTARTABLE: ReadonlySet<string> = new Set([
  'apps/deployments',
  'apps/statefulsets',
  'apps/daemonsets'
]);

export const kubeKindKey = (ref: { group: string; resource: string }): string =>
  `${ref.group}/${ref.resource}`;
