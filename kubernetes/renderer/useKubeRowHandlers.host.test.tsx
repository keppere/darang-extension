// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  const ok = <T,>(data: T) => Promise.resolve({ success: true, data });
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    ...globalThis.window,
    electron: {
      connection: {},
      sync: {
        loadTabs: () => ok(null),
        saveTabs: () => ok(undefined),
        loadTempOutput: () => ok(null),
        saveTempOutput: () => ok(undefined)
      },
      query: { releaseSession: () => ok(undefined) }
    }
  };
});
import { renderHook } from '@testing-library/react';
import type { LauncherRow } from '@host/renderer/launcherApps';
import { useKubeRowHandlers } from './useKubeRowHandlers';
import { pageRowKey, type KubeNode } from './kubeTree';

const openOverviewMock = vi.fn();
const openApplicationsMock = vi.fn();

vi.mock('./openKubeCluster', () => ({
  openKubeOverviewTab: (...args: unknown[]) => openOverviewMock(...args)
}));

vi.mock('./openKubeTool', () => ({
  openKubeApplications: (...args: unknown[]) => openApplicationsMock(...args)
}));

describe('useKubeRowHandlers for page rows', () => {
  const overviewRow: LauncherRow = {
    key: pageRowKey('overview'),
    title: 'Overview',
    depth: 0
  };
  const applicationsRow: LauncherRow = {
    key: pageRowKey('applications'),
    title: 'Applications',
    depth: 0
  };

  const nodes = new Map<string, KubeNode>([
    [overviewRow.key, { type: 'page', page: 'overview' }],
    [applicationsRow.key, { type: 'page', page: 'applications' }]
  ]);

  const tree = {
    nodes,
    toggle: vi.fn(),
    refresh: vi.fn()
  };

  const rows = [overviewRow, applicationsRow];

  it('activates overview to open the Overview tab', () => {
    openOverviewMock.mockClear();
    const { result } = renderHook(() => useKubeRowHandlers('cluster-1', tree, rows, new Map()));

    result.current.activate(overviewRow, { keepOpen: false });
    expect(openOverviewMock).toHaveBeenCalledWith('cluster-1');
  });

  it('activates applications to open the Applications tab', () => {
    openApplicationsMock.mockClear();
    const { result } = renderHook(() => useKubeRowHandlers('cluster-1', tree, rows, new Map()));

    result.current.activate(applicationsRow, { keepOpen: false });
    expect(openApplicationsMock).toHaveBeenCalledWith('cluster-1');
  });

  it('provides an Open action for page rows in the context menu', () => {
    openOverviewMock.mockClear();
    openApplicationsMock.mockClear();
    const { result } = renderHook(() => useKubeRowHandlers('cluster-1', tree, rows, new Map()));

    const overviewActions = result.current.actions(overviewRow);
    expect(overviewActions[0]?.label).toBe('Open');
    overviewActions[0]?.onClick?.();
    expect(openOverviewMock).toHaveBeenCalledWith('cluster-1');

    const appActions = result.current.actions(applicationsRow);
    expect(appActions[0]?.label).toBe('Open');
    appActions[0]?.onClick?.();
    expect(openApplicationsMock).toHaveBeenCalledWith('cluster-1');
  });

  it('shows Open as the primary label for page rows', () => {
    const { result } = renderHook(() => useKubeRowHandlers('cluster-1', tree, rows, new Map()));

    expect(result.current.primaryLabel(overviewRow)).toBe('Open');
    expect(result.current.primaryLabel(applicationsRow)).toBe('Open');
  });

  it('treats page rows as leaf rows for arrow navigation', () => {
    const { result } = renderHook(() => useKubeRowHandlers('cluster-1', tree, rows, new Map()));

    expect(result.current.onArrow?.(overviewRow, 'right')).toBe(false);
    expect(result.current.onArrow?.(overviewRow, 'left')).toBe(false);
  });
});
