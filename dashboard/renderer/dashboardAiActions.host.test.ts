// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
import type { DashboardWidget } from '@shared/types/query.types';
import { runDashboardAiAction, withKnownConnection } from './dashboardAiActions';
import { useDashboardStore } from './dashboard.store';

const { useConnectionsStore } = await import('@renderer/store/connections.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
const { useCloudStore } = await import('@renderer/store/cloud.store');
const { activateRendererExtensions } = await import('@host/renderer/lifecycle');
const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
activateRendererExtensions(RENDERER_EXTENSIONS);

describe('withKnownConnection', () => {
  beforeEach(() => {
    useConnectionsStore.setState({ configs: [{ id: 'real-1', name: 'Shop' }] as never });
  });

  it('drops a placeholder or invented connection so the dashboard’s own is used', () => {
    expect(
      withKnownConnection({ sql: 'SELECT 1', connectionId: '<id>', database: '<db>' })
    ).toEqual({ sql: 'SELECT 1' });
    expect(withKnownConnection({ sql: 'SELECT 1', connectionId: 'Shop', database: 'x' })).toEqual({
      sql: 'SELECT 1'
    });
    expect(withKnownConnection({ sql: 'SELECT 1', database: 'orphan-db' })).toEqual({
      sql: 'SELECT 1'
    });
  });

  it('keeps a connection that exists, with its database', () => {
    const spec = { sql: 'SELECT 1', connectionId: 'real-1', database: 'shop' };
    expect(withKnownConnection(spec)).toEqual(spec);
  });

  it('leaves a widget that names no connection alone', () => {
    const spec: { sql: string; connectionId?: string } = { sql: 'SELECT 1' };
    expect(withKnownConnection(spec)).toBe(spec);
  });
});

describe('widgets the assistant adds and changes', () => {
  const ctx = { connId: 'real-1', db: 'shop' } as Parameters<typeof runDashboardAiAction>[1];
  const widgetsOf = (tabId: string) => useDashboardStore.getState().dashboards[tabId].widgets;

  beforeEach(() => {
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
    useConnectionsStore.setState({ configs: [{ id: 'real-1' }, { id: 'real-2' }] as never });
  });

  const create = async (...widgets: Partial<DashboardWidget>[]) => {
    const outcome = await runDashboardAiAction(
      {
        type: 'create_dashboard',
        title: 'Sales',
        widgets: widgets.map(w => ({ type: 'line' as const, sql: 'SELECT 1', ...w }))
      },
      ctx
    );
    return (outcome as { tabId: string }).tabId;
  };

  it('stores a connection and database on every new widget', async () => {
    const tabId = await create(
      {},
      { connectionId: 'invented', database: 'x' },
      { connectionId: 'real-1' },
      { connectionId: 'real-2' }
    );
    expect(widgetsOf(tabId).map(w => [w.connectionId, w.database])).toEqual([
      ['real-1', 'shop'],
      ['real-1', 'shop'],
      ['real-1', 'shop'],
      ['real-2', undefined]
    ]);
  });

  it('does not keep the old database when it moves a widget to another connection', async () => {
    const tabId = await create({});
    const [widget] = widgetsOf(tabId);
    const update = (config: Partial<DashboardWidget>) =>
      runDashboardAiAction(
        { type: 'update_dashboard_widget', tabId, widgetId: widget.id, config },
        ctx
      );
    await update({ title: 'Renamed' });
    expect(widgetsOf(tabId)[0]).toMatchObject({ connectionId: 'real-1', database: 'shop' });
    await update({ connectionId: 'real-2' });
    expect(widgetsOf(tabId)[0].connectionId).toBe('real-2');
    expect(widgetsOf(tabId)[0].database).toBeUndefined();
  });

  it('deletes the saved document with the dashboard, as its approval says', async () => {
    const deleteDocument = vi.fn().mockResolvedValue(undefined);
    useCloudStore.setState({ deleteDocument } as never);
    const tabId = await create({});
    useTabsStore.setState(s => ({
      tabs: s.tabs.map(t => ({
        ...t,
        cloudDocumentId: 'doc-1',
        extension: { kind: 'dashboard', payload: { docId: 'doc-1' } }
      }))
    }));
    await runDashboardAiAction({ type: 'delete_dashboard', tabId }, ctx);
    expect(deleteDocument).toHaveBeenCalledWith('doc-1');
    expect(useTabsStore.getState().tabs.some(t => t.id === tabId)).toBe(false);
  });
});
