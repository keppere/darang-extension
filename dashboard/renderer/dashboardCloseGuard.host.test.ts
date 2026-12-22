// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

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

import { activateRendererExtensions } from '@host/renderer/lifecycle';
import { makeExtensionTabState, unsavedEditsOf } from '@host/renderer/tabKinds';
import { useDashboardStore } from './dashboard.store';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
activateRendererExtensions(RENDERER_EXTENSIONS);

const dashboardTab = {
  extension: makeExtensionTabState('dashboard', { docId: 'doc-1', mode: 'edit' })
};

// The tab close guard asks before closing a tab whose kind reports unsaved edits (UAT H-1: a dirty dashboard closed silently).
describe('dashboard unsaved edits seen by the close guard', () => {
  it('reports nothing for a saved dashboard', () => {
    useDashboardStore.getState().createDashboard('dash-clean');

    expect(unsavedEditsOf(dashboardTab)?.count('dash-clean')).toBe(0);
  });

  it('reports the unsaved changes of an edited dashboard', () => {
    useDashboardStore.getState().createDashboard('dash-dirty');
    useDashboardStore.getState().setDashboardTitle('dash-dirty', 'Changed');

    const edits = unsavedEditsOf(dashboardTab);
    expect(edits?.count('dash-dirty')).toBe(1);
    expect(edits?.describe(1)).toContain('unsaved changes to the dashboard');
  });

  it('is clean again after a save', () => {
    useDashboardStore.getState().markSaved('dash-dirty');

    expect(unsavedEditsOf(dashboardTab)?.count('dash-dirty')).toBe(0);
  });
});
