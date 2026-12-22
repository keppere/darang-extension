// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: {
      loadTabs: vi.fn(() => Promise.resolve({ tabs: [], activeTabId: null })),
      saveTabs: vi.fn(() => Promise.resolve())
    }
  },
  invoke: vi.fn()
}));

import type { KubeResourceInfo } from '@ext/kubernetes/shared/types';
import { kubeKindMenu } from './objectMenu';
import * as openObjectModule from './openKubeObject';
import * as openToolModule from './openKubeTool';

vi.mock('./openKubeObject', async importOriginal => {
  const actual = await importOriginal<typeof openObjectModule>();
  return {
    ...actual,
    openKubeKind: vi.fn(),
    openKubeObject: vi.fn()
  };
});

vi.mock('./openKubeTool', async importOriginal => {
  const actual = await importOriginal<typeof openToolModule>();
  return {
    ...actual,
    openKubeMultiList: vi.fn()
  };
});

describe('kubeKindMenu', () => {
  const sampleInfo: KubeResourceInfo = {
    group: 'apps',
    version: 'v1',
    resource: 'deployments',
    singular: 'deployment',
    kind: 'Deployment',
    namespaced: true,
    verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'],
    shortNames: ['deploy']
  };

  it('provides "Open list" and "List in all clusters" with ListTree icon', () => {
    const refresh = vi.fn();
    const items = kubeKindMenu('c1', sampleInfo, refresh);

    expect(items).toHaveLength(3);

    const [openList, listAll, refreshItem] = items;

    // Check Open list
    expect(openList.label).toBe('Open list');
    expect(openList.icon).toBeDefined();
    const { container: openListIconEl } = render(openList.icon as React.ReactElement);
    expect(openListIconEl.querySelector('svg')?.classList.contains('lucide-list-tree')).toBe(true);

    openList.onClick?.();
    expect(openObjectModule.openKubeKind).toHaveBeenCalledWith('c1', sampleInfo);

    // Check List in all clusters
    expect(listAll.label).toBe('List in all clusters');
    expect(listAll.icon).toBeDefined();
    const { container: listAllIconEl } = render(listAll.icon as React.ReactElement);
    expect(listAllIconEl.querySelector('svg')?.classList.contains('lucide-list-tree')).toBe(true);

    listAll.onClick?.();
    expect(openToolModule.openKubeMultiList).toHaveBeenCalledWith(
      'c1',
      { group: 'apps', version: 'v1', resource: 'deployments' },
      'Deployments'
    );

    // Check Refresh
    expect(refreshItem.label).toBe('Refresh');
    refreshItem.onClick?.();
    expect(refresh).toHaveBeenCalledOnce();
  });
});
