import {
  openKubeListTab,
  openKubeLogsTab,
  openKubeObjectTab,
  openKubeShellTab,
  setKubeView
} from './kubeTabs';
import { useKubeStore } from './kube.store';
import type { KubeObjectRef, KubeResourceInfo } from '@ext/kubernetes/shared/types';
import { kubeKindTitle } from './kubeTree';

/** Open a kind's list in a tab under its cluster (the one that is open, if it already is). */
export function openKubeKind(clusterId: string, info: KubeResourceInfo): string {
  return openKubeListTab(
    clusterId,
    { group: info.group, version: info.version, resource: info.resource },
    kubeKindTitle(info)
  );
}

/**
 * Open one object in a tab under its cluster. Every surface that opens an object (the tree, a list's rows,
 * the launcher's search, a related-object link) comes through here, so they behave the same.
 */
export function openKubeObject(
  clusterId: string,
  ref: KubeObjectRef,
  view?: 'yaml' | 'events'
): string {
  const id = openKubeObjectTab(clusterId, ref, ref.name);
  if (view) setKubeView(id, view);
  return id;
}

/** What a link names: enough to find the kind among the cluster's resources and open the object. */
export interface KubeLink {
  kind: string;
  name: string;
  namespace?: string;
  /** `apps/v1`, `v1`: tells two kinds of one name apart (an Event of `events.k8s.io`, a Node of `metrics.k8s.io`). */
  apiVersion?: string;
  /** The exact object, when the caller knows it: opened as it is. */
  ref?: KubeObjectRef;
}

/**
 * Open the object a link names, looking its kind up in the cluster's discovered resources. A namespaced kind with no namespace in
 * the link takes `fallbackNamespace` (the page the link is on). Returns the tab id.
 */
export function openKubeLink(
  clusterId: string,
  link: KubeLink,
  fallbackNamespace?: string
): string {
  const resources = useKubeStore.getState().resources[clusterId];
  const group = link.apiVersion
    ? link.apiVersion.includes('/')
      ? link.apiVersion.split('/')[0]
      : ''
    : undefined;
  const sameKind = resources?.filter(r => r.kind.toLowerCase() === link.kind.toLowerCase()) ?? [];
  const match = sameKind.find(r => r.group === group) ?? sameKind[0];
  const ref: KubeObjectRef = {
    group: match?.group ?? group ?? '',
    version: match?.version ?? link.apiVersion?.split('/').pop() ?? 'v1',
    resource: match?.resource ?? `${link.kind.toLowerCase()}s`,
    kind: match?.kind ?? link.kind,
    name: link.name,
    namespace: link.namespace ?? (match?.namespaced ? fallbackNamespace : undefined)
  };
  return openKubeObject(clusterId, ref);
}

/** The pod an object is, for the actions only a pod has (logs, a shell). */
export const isPodRef = (ref: Pick<KubeObjectRef, 'group' | 'resource'>): boolean =>
  ref.group === '' && ref.resource === 'pods';

/** A pod's log in a tab under its cluster. */
export function openKubeLogs(clusterId: string, pod: KubeObjectRef, container?: string): string {
  return openKubeLogsTab(clusterId, pod, container);
}

/** A shell in one of a pod's containers, in a tab of its own. */
export function openKubeShell(clusterId: string, pod: KubeObjectRef, container?: string): string {
  return openKubeShellTab(clusterId, pod, container);
}
