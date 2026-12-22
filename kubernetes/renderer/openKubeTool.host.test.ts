// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from 'vitest';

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
const { activateForTest } = await import('@host/renderer/testing/activateForTest');
const { kubernetesRenderer } = await import('./index');
const { listKubeTabs } = await import('./kubeTabs');

activateForTest(kubernetesRenderer);
const tabById = (id: string) => listKubeTabs().find(t => t.id === id);
const { openKubeApplication, openKubeApplications } = await import('./openKubeTool');

describe('openKubeTool — applications', () => {
  beforeEach(() => {
    useTabsStore.setState({ tabs: [], activeTabId: null });
  });

  it('openKubeApplications opens one tab per cluster', () => {
    const id1 = openKubeApplications('c1');
    const tab1 = tabById(id1);
    expect(tab1).toBeDefined();
    expect(tab1?.kubeTool).toBe('applications');
    expect(tab1?.title).toBe('Applications');

    // Asking again returns the existing tab
    const id2 = openKubeApplications('c1');
    expect(id2).toBe(id1);
    expect(listKubeTabs()).toHaveLength(1);

    // Another cluster opens a second tab
    const id3 = openKubeApplications('c2');
    expect(id3).not.toBe(id1);
    expect(listKubeTabs()).toHaveLength(2);
  });

  it('openKubeApplication opens one tab per namespace and instance', () => {
    const id1 = openKubeApplication('c1', {
      namespace: 'prod',
      instance: 'frontend',
      labelSelector: 'app.kubernetes.io/instance=frontend'
    });
    const tab1 = tabById(id1);
    expect(tab1).toBeDefined();
    expect(tab1?.kubeTool).toBe('application');
    expect(tab1?.title).toBe('frontend');
    expect(tab1?.kubeToolArgs?.application?.labelSelector).toBe(
      'app.kubernetes.io/instance=frontend'
    );

    // Asking again for the same namespace and instance shows the existing tab
    const id2 = openKubeApplication('c1', {
      namespace: 'prod',
      instance: 'frontend',
      labelSelector: 'app.kubernetes.io/instance=frontend'
    });
    expect(id2).toBe(id1);
    expect(listKubeTabs()).toHaveLength(1);

    // A different instance in the same namespace opens another tab
    const id3 = openKubeApplication('c1', {
      namespace: 'prod',
      instance: 'backend'
    });
    expect(id3).not.toBe(id1);
    expect(listKubeTabs()).toHaveLength(2);

    // Same instance in a different namespace opens another tab
    const id4 = openKubeApplication('c1', {
      namespace: 'staging',
      instance: 'frontend'
    });
    expect(id4).not.toBe(id1);
    expect(listKubeTabs()).toHaveLength(3);
  });
});
