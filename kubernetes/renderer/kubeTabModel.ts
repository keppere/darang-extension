// The Kubernetes tab kinds' model: payloads, the view's shape and the section key. Kept apart from `kubeTabs.ts`, which
// opens tabs through the tabs store: the renderer entry imports this one and must load in plain Node (registry.test.ts).
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import type { ExtensionTabRef } from '@host/renderer/tabKinds';

/** The cluster tools that open in a tab of their own. */
export type KubeToolId =
  | 'rbac'
  | 'forwards'
  | 'helm'
  | 'create'
  | 'kubectl'
  | 'multi-list'
  | 'compare'
  | 'merged-logs'
  | 'applications'
  | 'application'
  | 'terminal';

/** What a cluster tool is on; each tool reads the fields it needs. */
export interface KubeToolArgs {
  /** Set by the store: what makes asking for the same tool again show this tab. */
  key?: string;
  /** `terminal`: command to type once the shell is ready. */
  runCommand?: string;
  /** `multi-list`: the kind listed across clusters. */
  resource?: { group: string; version: string; resource: string };
  /** `multi-list`: the clusters. */
  clusterIds?: string[];
  /** `application`: the application a page is on (workloads of one instance label in one namespace). */
  application?: { namespace: string; instance: string; labelSelector?: string };
  /** `rbac`, `create`: the namespace it starts on. */
  namespace?: string;
  /** `helm`: the release shown, when one is. */
  release?: { namespace: string; name: string };
  /** `compare`: the object, and the one in another cluster it is compared with. */
  ref?: KubeObjectRef;
  other?: { clusterId: string; ref: KubeObjectRef };
  /** `merged-logs`: the pods a workload or Service stands for. */
  selector?: { namespace: string; labelSelector: string; label: string };
  /** `create`: the template it starts from. */
  template?: string;
}

/** A kind of resource, as a list tab lists it. */
export interface KubeResourceKey {
  group: string;
  version: string;
  resource: string;
}

/** Which part of an object tab is in front. Kept with the tab, so it survives a restart. */
export type KubeObjectView = 'overview' | 'form' | 'yaml' | 'events';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    /**
     * A cluster's navigation tab: the cluster's counterpart of a database's Schema tab, first in its section, never closed
     * by the user and never saved.
     */
    'kube-resources': { clusterId: string };
    /** A cluster's overview: health, what needs attention. One per cluster. */
    'kube-overview': { clusterId: string };
    /** One kind of resource listed on the results grid (Pods, Deployments…). One per kind and cluster. */
    'kube-list': { clusterId: string; resource: KubeResourceKey };
    /** One object: its overview, YAML, events. One per object. */
    'kube-object': { clusterId: string; object: KubeObjectRef; view?: KubeObjectView };
    /** A pod's log. One per pod and container. */
    'kube-logs': { clusterId: string; pod: KubeObjectRef; container?: string };
    /** A shell in a pod's container: a live session, never saved, so a restart does not reopen one by itself. */
    'kube-shell': { clusterId: string; pod: KubeObjectRef; container?: string };
    /**
     * One of the cluster tools that are not a kind, an object or a stream (RBAC, forwards, Helm, create, kubectl, a list
     * across clusters, a comparison, merged logs, applications, a terminal).
     */
    'kube-tool': { clusterId: string; tool: KubeToolId; args?: KubeToolArgs };
  }
}

export type KubeTabKind =
  | 'kube-resources'
  | 'kube-overview'
  | 'kube-list'
  | 'kube-object'
  | 'kube-logs'
  | 'kube-shell'
  | 'kube-tool';

export const KUBE_TAB_KINDS: readonly KubeTabKind[] = [
  'kube-resources',
  'kube-overview',
  'kube-list',
  'kube-object',
  'kube-logs',
  'kube-shell',
  'kube-tool'
];

export const isKubeTabKind = (kind: string): kind is KubeTabKind =>
  (KUBE_TAB_KINDS as readonly string[]).includes(kind);

/** What a Kubernetes tab's view reads: the tab and its payload, under the names the views were written with. */
export interface KubeTab {
  id: string;
  title: string;
  kubeClusterId: string;
  kubeResource?: KubeResourceKey;
  kubeObject?: KubeObjectRef;
  kubeView?: KubeObjectView;
  kubeContainer?: string;
  kubeTool?: KubeToolId;
  kubeToolArgs?: KubeToolArgs;
}

/** A Kubernetes tab with its kind and payload paired, so a switch on `kind` narrows the payload. */
type KubeTabRef = { [K in KubeTabKind]: ExtensionTabRef<K> }[KubeTabKind];

/** An open Kubernetes tab of any kind, as the views and the close guard see it; undefined for another extension's tab. */
export function kubeTabOf(tab: ExtensionTabRef): KubeTab | undefined {
  if (!isKubeTabKind(tab.kind)) return undefined;
  const ref = tab as KubeTabRef;
  const base = { id: ref.tabId, title: ref.title };
  switch (ref.kind) {
    case 'kube-resources':
    case 'kube-overview':
      return { ...base, kubeClusterId: ref.payload.clusterId };
    case 'kube-list':
      return { ...base, kubeClusterId: ref.payload.clusterId, kubeResource: ref.payload.resource };
    case 'kube-object':
      return {
        ...base,
        kubeClusterId: ref.payload.clusterId,
        kubeObject: ref.payload.object,
        kubeView: ref.payload.view
      };
    case 'kube-logs':
    case 'kube-shell':
      return {
        ...base,
        kubeClusterId: ref.payload.clusterId,
        kubeObject: ref.payload.pod,
        kubeContainer: ref.payload.container
      };
    case 'kube-tool':
      return {
        ...base,
        kubeClusterId: ref.payload.clusterId,
        kubeTool: ref.payload.tool,
        kubeToolArgs: ref.payload.args
      };
    default:
      return ref satisfies never;
  }
}

/** The sidebar section of one cluster: every tab open on it. */
export const kubeSectionKey = (clusterId: string | undefined): string => `kube:${clusterId ?? ''}`;
