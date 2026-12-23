// @vitest-environment happy-dom
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activateRendererExtensions } from '@host/renderer/lifecycle';
import { getDocumentKindUi } from '@host/renderer/documentKinds';
import { getTabKind, normalizeStoredTab } from '@host/renderer/tabKinds';
import { useTabDirty } from '@host/renderer/testing/tabs';
import { useDashboardStore } from './dashboard.store';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
type EditorTab = Parameters<typeof useTabDirty>[0];

vi.mock('@renderer/bridge/api', () => ({
  api: {
    file: { read: vi.fn() },
    sync: {
      loadTabs: vi.fn().mockResolvedValue({ success: true, data: null }),
      saveTabs: vi.fn().mockResolvedValue({ success: true, data: null })
    }
  },
  invoke: vi.fn()
}));

activateRendererExtensions(RENDERER_EXTENSIONS);

function DirtyProbe({ tab }: { tab: EditorTab }) {
  const dirty = useTabDirty(tab);
  return createElement('span', { 'data-testid': 'dirty' }, dirty ? 'dirty' : 'clean');
}

describe('dashboardRenderer registration & manual save', () => {
  afterEach(cleanup);

  it('registers persisted, pinned dashboard tab kind with v1 migration', () => {
    const def = getTabKind('dashboard');
    expect(def).toBeDefined();
    expect(def?.persisted).toBe(true);
    expect(def?.pinned).toBe(true);

    const migrated = normalizeStoredTab({
      id: 'dash-1',
      title: 'Sales',
      isDashboardTab: true,
      dashboardMode: 'edit',
      cloudDocumentId: 'cloud-1',
      filePath: '/tmp/sales.ddb'
    });
    expect(migrated.isDashboardTab).toBeUndefined();
    expect(migrated.extension).toEqual({
      kind: 'dashboard',
      payload: {
        docId: 'cloud-1',
        filePath: '/tmp/sales.ddb',
        mode: 'edit'
      }
    });

    const notDash = normalizeStoredTab({
      id: 'q-1',
      title: 'Query',
      isBrowseTab: false
    });
    expect(notDash.extension).not.toMatchObject({ kind: 'dashboard' });
  });

  it('tracks manual-save dirty state reactively via isDirty/subscribeDirty rather than saveFailed', () => {
    const docUi = getDocumentKindUi('dashboard');
    expect(docUi?.supportsManualSave).toBe(true);
    expect(docUi?.autosaves).toBe(false);
    expect(docUi?.saveFailed).toBeUndefined();

    useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
    useDashboardStore.getState().createDashboard('dash-dirty');

    const tab = {
      id: 'dash-dirty',
      title: 'Metrics',
      extension: { kind: 'dashboard', payload: {} }
    } as EditorTab;

    render(createElement(DirtyProbe, { tab }));
    expect(screen.getByTestId('dirty').textContent).toBe('clean');

    act(() => {
      useDashboardStore.getState().setDashboardTitle('dash-dirty', 'Updated Metrics');
    });
    expect(screen.getByTestId('dirty').textContent).toBe('dirty');

    act(() => {
      useDashboardStore.getState().markSaved('dash-dirty');
    });
    expect(screen.getByTestId('dirty').textContent).toBe('clean');
  });
});
