// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./kube.api', () => ({
  kubeApi: { disconnect: vi.fn(() => Promise.resolve()) }
}));

/**
 * A Kubernetes cluster's tabs as extension tab kinds: the navigation tab that sits first and is never closed on its
 * own, one overview and one list per kind and one tab per object, where they are listed, what is saved, and tabs
 * saved by a version before the move (`migrateV1`).
 */

const ok = <T>(data: T) => Promise.resolve({ success: true, data });

(globalThis as unknown as { window: Record<string, unknown> }).window = {
  electron: {
    sync: {
      clearTempOutput: () => ok(undefined),
      loadTabs: () => ok(null),
      saveTabs: () => ok(undefined),
      loadTempOutput: () => ok(null),
      saveTempOutput: () => ok(undefined)
    },
    query: { releaseSession: () => ok(undefined) }
  }
};

const { useTabsStore } = await import('@renderer/store/tabs.store');
const {
  isStickyTab,
  isWorkspaceTab,
  partitionTabsBySession,
  sessionKeyOf,
  tabSectionKey,
  WORKSPACE_SESSION_KEY
} = await import('@renderer/store/tabs/tabs.session');
const { isPlainQueryTab } = await import('@renderer/store/tabs/tabs.utils');
const { isPinnedTabType } = await import('@host/renderer/testing/tabs');
const { normalizeStoredTab, getTabKind, readExtensionTab, makeExtensionTabState, unsavedEditsOf } =
  await import('@host/renderer/tabKinds');
const { activateForTest } = await import('@host/renderer/testing/activateForTest');
const { useKubeEditDraftStore } = await import('./kubeEditDraft.store');
const { useKubeStore } = await import('./kube.store');
const { closeKubeCluster } = await import('./closeKubeCluster');
const tabs = await import('./kubeTabs');
const { kubernetesRenderer } = await import('./index');

// The Kubernetes tab kinds and close guard, registered as the app's startup does.
activateForTest(kubernetesRenderer);

const pods = { group: '', version: 'v1', resource: 'pods' };
const ref = (name: string, namespace = 'a') => ({ ...pods, kind: 'Pod', name, namespace });

const storeTab = (id: string) => useTabsStore.getState().tabs.find(t => t.id === id)!;
const kubeTabs = (clusterId = 'k1') =>
  tabs.listKubeTabs().filter(t => t.kubeClusterId === clusterId);
const kindOf = (id: string) => readExtensionTab(storeTab(id).extension!).kind;

beforeEach(() => useTabsStore.setState({ tabs: [], activeTabId: null }));

describe('Kubernetes tabs', () => {
  it('belong to their cluster, not to any database session', () => {
    const id = tabs.openKubeListTab('k1', pods, 'Pods');
    const tab = storeTab(id);
    expect(isWorkspaceTab(tab)).toBe(true);
    expect(tabSectionKey(tab)).toBe(tabs.kubeSectionKey('k1'));
    expect(tabSectionKey(tab)).toBe('kube:k1');
    expect(sessionKeyOf(tab)).toBe(WORKSPACE_SESSION_KEY);
    // Not a query tab, so closing one never asks about SQL it does not have.
    expect(isPlainQueryTab(tab)).toBe(false);
  });

  it('puts the navigation tab first in the cluster section, wherever the others are, without taking focus', () => {
    tabs.openKubeOverviewTab('k1', 'Overview');
    tabs.openKubeListTab('k1', pods, 'Pods');
    const active = useTabsStore.getState().activeTabId;
    const id = tabs.ensureKubeResourcesTab('k1');
    expect(useTabsStore.getState().tabs[0].id).toBe(id);
    expect(kindOf(id)).toBe('kube-resources');
    expect(useTabsStore.getState().activeTabId).toBe(active);
    // Asking again finds it.
    expect(tabs.ensureKubeResourcesTab('k1')).toBe(id);
    expect(useTabsStore.getState().tabs.filter(t => isStickyTab(t))).toHaveLength(1);
  });

  it("keeps each cluster's navigation tab in its own section", () => {
    tabs.openKubeOverviewTab('k1', 'Overview');
    tabs.openKubeOverviewTab('k2', 'Overview');
    tabs.ensureKubeResourcesTab('k2');
    tabs.ensureKubeResourcesTab('k1');
    const order = tabs
      .listKubeTabs()
      .sort(
        (a, b) =>
          useTabsStore.getState().tabs.findIndex(t => t.id === a.id) -
          useTabsStore.getState().tabs.findIndex(t => t.id === b.id)
      )
      .map(t => `${t.kubeClusterId}:${kindOf(t.id) === 'kube-resources' ? 'nav' : 'overview'}`);
    expect(order.indexOf('k1:nav')).toBeLessThan(order.indexOf('k1:overview'));
    expect(order.indexOf('k2:nav')).toBeLessThan(order.indexOf('k2:overview'));
  });

  it('shows the tab already open for a list, an object or the overview, instead of opening a second', () => {
    const list = tabs.openKubeListTab('k1', pods, 'Pods');
    const object = tabs.openKubeObjectTab('k1', ref('p1'), 'p1');
    const overview = tabs.openKubeOverviewTab('k1', 'Overview');
    tabs.openKubeOverviewTab('k1', 'Overview');
    expect(tabs.openKubeListTab('k1', pods, 'Pods')).toBe(list);
    expect(tabs.openKubeObjectTab('k1', ref('p1'), 'p1')).toBe(object);
    expect(useTabsStore.getState().activeTabId).toBe(object);
    expect(tabs.openKubeOverviewTab('k1', 'Overview')).toBe(overview);
    expect(kubeTabs()).toHaveLength(3);
  });

  it('opens a separate tab for a same-named object in another namespace, or on another cluster', () => {
    const a = tabs.openKubeObjectTab('k1', ref('p1', 'a'), 'p1');
    const b = tabs.openKubeObjectTab('k1', ref('p1', 'b'), 'p1');
    const other = tabs.openKubeObjectTab('k2', ref('p1', 'a'), 'p1');
    expect(new Set([a, b, other]).size).toBe(3);
  });

  it('remembers which part of an object is in front', () => {
    const id = tabs.openKubeObjectTab('k1', ref('p1'), 'p1');
    tabs.setKubeView(id, 'yaml');
    expect(kubeTabs().find(t => t.id === id)!.kubeView).toBe('yaml');
  });

  it('cannot be closed by closing the others: the navigation tab stays', async () => {
    const nav = tabs.ensureKubeResourcesTab('k1');
    const list = tabs.openKubeListTab('k1', pods, 'Pods');
    expect(isStickyTab(storeTab(nav))).toBe(true);
    useTabsStore.getState().closeTab(nav);
    await useTabsStore.getState().closeTabs([list]);
    expect(kubeTabs().map(t => t.id)).toEqual([nav]);
  });

  it('is not written with the sessions: the navigation tab is rebuilt, the rest is kept with the workspace', () => {
    tabs.ensureKubeResourcesTab('k1');
    tabs.openKubeListTab('k1', pods, 'Pods');
    const saved =
      partitionTabsBySession(useTabsStore.getState().tabs).get(WORKSPACE_SESSION_KEY) ?? [];
    expect(saved.map(t => t.title)).toEqual(['Pods']);
  });
});

describe('cluster tools', () => {
  it('saves a tool that only reads, but never a live kubectl or terminal', () => {
    tabs.openKubeToolTab('k1', 'applications', 'Applications', undefined, 'applications');
    tabs.openKubeToolTab('k1', 'kubectl', 'kubectl');
    tabs.openKubeToolTab('k1', 'terminal', 'Terminal');
    const saved = [...partitionTabsBySession(useTabsStore.getState().tabs).values()].flat();
    expect(saved.map(t => t.title)).toEqual(['Applications']);
  });

  it('keeps a live tool mounted, and lets one that only reads go cold', () => {
    const forwards = tabs.openKubeToolTab('k1', 'forwards', 'Forwards', undefined, 'forwards');
    const rbac = tabs.openKubeToolTab('k1', 'rbac', 'Access', undefined, 'rbac');
    expect(isPinnedTabType(storeTab(forwards))).toBe(true);
    expect(isPinnedTabType(storeTab(rbac))).toBe(false);
  });

  it('tells the open tool tab its new arguments when asked again under the same key', () => {
    const ref1 = ref('p1');
    const id = tabs.openKubeToolTab('k1', 'forwards', 'Forwards', undefined, 'forwards');
    expect(tabs.openKubeToolTab('k1', 'forwards', 'Forwards', { ref: ref1 }, 'forwards')).toBe(id);
    expect(kubeTabs().find(t => t.id === id)?.kubeToolArgs).toEqual({ ref: ref1, key: 'forwards' });
  });
});

describe('closing a cluster', () => {
  it('drops its tabs and its connection together, so nothing is left to bring it back', async () => {
    tabs.ensureKubeResourcesTab('k1');
    tabs.openKubeListTab('k1', pods, 'Pods');
    tabs.ensureKubeResourcesTab('k2');
    useKubeStore.setState({
      connections: { k1: { state: 'connected' }, k2: { state: 'connected' } }
    });

    await closeKubeCluster('k1');

    expect(kubeTabs('k1')).toEqual([]);
    expect(kubeTabs('k2')).toHaveLength(1);
    expect(useKubeStore.getState().connections.k1).toBeUndefined();
    expect(useKubeStore.getState().connections.k2).toBeDefined();
  });
});

describe('logs and shells', () => {
  const pod = (name = 'api-1') => ({ ...pods, kind: 'Pod', name, namespace: 'a' });

  it('open one log per pod and container, but a new shell every time', () => {
    const log = tabs.openKubeLogsTab('k1', pod(), 'api');
    expect(tabs.openKubeLogsTab('k1', pod(), 'api')).toBe(log);
    expect(tabs.openKubeLogsTab('k1', pod(), 'sidecar')).not.toBe(log);
    expect(tabs.openKubeLogsTab('k1', pod('other'), 'api')).not.toBe(log);
    const a = tabs.openKubeShellTab('k1', pod(), 'api');
    const b = tabs.openKubeShellTab('k1', pod(), 'api');
    expect(a).not.toBe(b);
  });

  it('sit in the cluster section, as workspace tabs', () => {
    for (const id of [tabs.openKubeLogsTab('k1', pod()), tabs.openKubeShellTab('k1', pod())]) {
      const tab = storeTab(id);
      expect(isWorkspaceTab(tab)).toBe(true);
      expect(tabSectionKey(tab)).toBe(tabs.kubeSectionKey('k1'));
    }
  });

  it('never saves a shell, so a restart does not open one by itself', () => {
    tabs.openKubeLogsTab('k1', pod());
    tabs.openKubeShellTab('k1', pod());
    const saved = [...partitionTabsBySession(useTabsStore.getState().tabs).values()].flat();
    expect(saved.map(t => readExtensionTab(t.extension!).kind)).toEqual(['kube-logs']);
  });

  it('remembers the container a tab is on', () => {
    const id = tabs.openKubeLogsTab('k1', pod(), 'api');
    tabs.setKubeContainer(id, 'sidecar');
    expect(kubeTabs().find(t => t.id === id)?.kubeContainer).toBe('sidecar');
  });
});

describe('tabs saved before Kubernetes tabs were an extension’s', () => {
  const saved = (fields: Record<string, unknown>) => ({
    id: 't1',
    title: 'saved',
    connectionId: '',
    sql: '',
    isBrowseTab: false,
    kubeClusterId: 'k1',
    ...fields
  });
  const migrate = (fields: Record<string, unknown>) =>
    normalizeStoredTab(saved(fields)).extension as { kind: string; payload: unknown } | undefined;

  it('come back as the kind their flag named, with their fields as the payload', () => {
    expect(migrate({ isKubeOverviewTab: true })).toEqual({
      kind: 'kube-overview',
      payload: { clusterId: 'k1' }
    });
    expect(migrate({ isKubeListTab: true, kubeResource: pods })).toEqual({
      kind: 'kube-list',
      payload: { clusterId: 'k1', resource: pods }
    });
    expect(migrate({ isKubeObjectTab: true, kubeObject: ref('p1'), kubeView: 'yaml' })).toEqual({
      kind: 'kube-object',
      payload: { clusterId: 'k1', object: ref('p1'), view: 'yaml' }
    });
    expect(migrate({ isKubeLogsTab: true, kubeObject: ref('p1'), kubeContainer: 'api' })).toEqual({
      kind: 'kube-logs',
      payload: { clusterId: 'k1', pod: ref('p1'), container: 'api' }
    });
    const args = { key: 'helm', release: { namespace: 'n', name: 'r' } };
    expect(migrate({ isKubeToolTab: true, kubeTool: 'helm', kubeToolArgs: args })).toEqual({
      kind: 'kube-tool',
      payload: { clusterId: 'k1', tool: 'helm', args }
    });
  });

  it('keep the fields every tab has (id, title) and drop the old flags', () => {
    const tab = normalizeStoredTab(saved({ isKubeOverviewTab: true }));
    expect(tab.id).toBe('t1');
    expect(tab.title).toBe('saved');
    expect(tab.isKubeOverviewTab).toBeUndefined();
    expect(tab.kubeClusterId).toBeUndefined();
  });

  it('are queries, as a record no kind claims is, when their fields are not what the kind needs', () => {
    expect(migrate({ isKubeListTab: true })?.kind).toBe('query');
    expect(migrate({ isKubeObjectTab: true, kubeObject: 'p1' })?.kind).toBe('query');
    expect(migrate({ isKubeToolTab: true, kubeTool: 'not-a-tool' })?.kind).toBe('query');
    expect(migrate({ isKubeOverviewTab: true, kubeClusterId: 7 })?.kind).toBe('query');
  });
});

describe('tab icons', () => {
  it('draw an object by its kind and a tool by its own icon', () => {
    const object = getTabKind('kube-object')!.icon({
      clusterId: 'k1',
      object: {
        group: 'apps',
        version: 'v1',
        resource: 'deployments',
        kind: 'Deployment',
        name: 'd'
      }
    });
    const terminal = getTabKind('kube-tool')!.icon({ clusterId: 'k1', tool: 'terminal' });
    const rbac = getTabKind('kube-tool')!.icon({ clusterId: 'k1', tool: 'rbac' });
    expect(object).toBeTruthy();
    expect((terminal as { props: { className: string } }).props.className).toBe('text-success');
    expect((rbac as { props: { className: string } }).props.className).toBe('text-accent');
  });

  it("counts an object page's unsaved edits, for the question before it closes", () => {
    const id = tabs.openKubeListTab('k1', pods, 'Pods');
    expect(unsavedEditsOf(storeTab(id))).toBeUndefined();
    const objectTab = {
      extension: makeExtensionTabState('kube-object', {
        clusterId: 'k1',
        object: ref('web')
      } as never)
    };
    const edits = unsavedEditsOf(objectTab)!;
    useKubeEditDraftStore.getState().update(
      't1',
      () =>
        ({
          entries: new Map([
            ['a', {}],
            ['b', {}]
          ])
        }) as never
    );
    expect(edits.count('t1')).toBe(2);
    expect(edits.describe(2)).toBe('2 unsaved edits to an object (never applied to the cluster)');
    useKubeEditDraftStore.getState().clear('t1');
    expect(edits.count('t1')).toBe(0);
  });
});
