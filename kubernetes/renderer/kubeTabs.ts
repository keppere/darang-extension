import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import type { ExtensionTabRef } from '@host/renderer/tabKinds';
import { focusTab, listTabs, openTab, updateTabPayload } from '@host/renderer/tabs';
import {
  KUBE_TAB_KINDS,
  kubeTabOf,
  type KubeObjectView,
  type KubeResourceKey,
  type KubeTab,
  type KubeTabKind,
  type KubeToolArgs,
  type KubeToolId
} from './kubeTabModel';

export * from './kubeTabModel';

/** Every open Kubernetes tab, of every kind, in opening order. */
export function listKubeTabs(): KubeTab[] {
  return KUBE_TAB_KINDS.flatMap(kind => listTabs(kind)).flatMap(ref => kubeTabOf(ref) ?? []);
}

/** Show the open tab of `kind` that `matches`, or open one. */
function showOrOpen<K extends KubeTabKind>(
  kind: K,
  matches: (ref: ExtensionTabRef<K>) => boolean,
  open: () => string
): string {
  const found = listTabs(kind).find(matches);
  if (!found) return open();
  focusTab(found.tabId);
  return found.tabId;
}

/** The cluster's navigation tab, first in its section. Takes no focus. */
export const ensureKubeResourcesTab = (clusterId: string): string =>
  openTab('kube-resources', { clusterId }, { title: 'Resources' });

export const openKubeOverviewTab = (clusterId: string, title: string): string =>
  showOrOpen(
    'kube-overview',
    ref => ref.payload.clusterId === clusterId,
    () => openTab('kube-overview', { clusterId }, { title })
  );

/** One list of a kind per cluster: asking again shows the one that is open. */
export const openKubeListTab = (
  clusterId: string,
  resource: KubeResourceKey,
  title: string
): string =>
  showOrOpen(
    'kube-list',
    ({ payload }) =>
      payload.clusterId === clusterId &&
      payload.resource.group === resource.group &&
      payload.resource.resource === resource.resource,
    () => openTab('kube-list', { clusterId, resource }, { title })
  );

/** One tab per object: asking again shows the one that is open. */
export const openKubeObjectTab = (
  clusterId: string,
  object: KubeObjectRef,
  title: string
): string =>
  showOrOpen(
    'kube-object',
    ({ payload }) =>
      payload.clusterId === clusterId &&
      payload.object.group === object.group &&
      payload.object.resource === object.resource &&
      payload.object.namespace === object.namespace &&
      payload.object.name === object.name,
    () => openTab('kube-object', { clusterId, object }, { title })
  );

export function setKubeView(tabId: string, view: KubeObjectView): void {
  updateTabPayload(tabId, 'kube-object', payload => ({ ...payload, view }));
}

/** One log per pod and container: asking again shows the one that is open. */
export const openKubeLogsTab = (
  clusterId: string,
  pod: KubeObjectRef,
  container?: string
): string =>
  showOrOpen(
    'kube-logs',
    ({ payload }) =>
      payload.clusterId === clusterId &&
      payload.pod.namespace === pod.namespace &&
      payload.pod.name === pod.name &&
      (container === undefined || payload.container === container),
    () => openTab('kube-logs', { clusterId, pod, container }, { title: `Logs · ${pod.name}` })
  );

/** A new shell every time: two shells in one pod are two tabs. */
export const openKubeShellTab = (
  clusterId: string,
  pod: KubeObjectRef,
  container?: string
): string => openTab('kube-shell', { clusterId, pod, container }, { title: `Shell · ${pod.name}` });

/** The container a log or shell tab is on. */
export function setKubeContainer(tabId: string, container: string): void {
  for (const kind of ['kube-logs', 'kube-shell'] as const) {
    updateTabPayload(tabId, kind, payload => ({ ...payload, container }));
  }
}

/**
 * A cluster tool in a tab. With a `key`, asking again shows the one that is open (and tells it the new `args`, the
 * Forwards tab for another pod); without, every call opens a new one (two kubectl tabs are two tabs).
 */
export function openKubeToolTab(
  clusterId: string,
  tool: KubeToolId,
  title: string,
  args?: KubeToolArgs,
  key?: string
): string {
  if (key !== undefined) {
    const open = listTabs('kube-tool').find(
      ({ payload }) =>
        payload.clusterId === clusterId && payload.tool === tool && payload.args?.key === key
    );
    if (open) {
      if (args) updateTabPayload(open.tabId, 'kube-tool', p => ({ ...p, args: { ...args, key } }));
      focusTab(open.tabId);
      return open.tabId;
    }
  }
  return openTab(
    'kube-tool',
    { clusterId, tool, args: key === undefined ? args : { ...args, key } },
    { title }
  );
}

/** Rewrite a tool tab's arguments (a terminal's command typed once). */
export function updateKubeToolArgs(
  tabId: string,
  update: (args: KubeToolArgs | undefined) => KubeToolArgs | undefined
): void {
  updateTabPayload(tabId, 'kube-tool', payload => ({ ...payload, args: update(payload.args) }));
}
