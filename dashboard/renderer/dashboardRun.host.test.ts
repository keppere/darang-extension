// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

const bridge = vi.hoisted(() => ({ executeWidget: vi.fn(), cancelWidget: vi.fn() }));
vi.mock('@renderer/bridge/api', () => ({
  api: {
    sync: {
      loadTabs: vi.fn().mockResolvedValue(null),
      saveTabs: vi.fn().mockResolvedValue(undefined)
    }
  },
  invoke: (p: Promise<unknown>) => p
}));
vi.mock('@renderer/bridge/query.api', () => ({ queryApi: bridge }));

import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { useSettingsStore } from '@host/renderer/settings';
import type { DashboardWidget } from '@shared/types/query.types';
import { activateRendererExtensions } from '@host/renderer/lifecycle';
import { DashboardRunner } from '@ext/dashboard/renderer/execution/DashboardRunner';
import { dashboardRunners, refreshDashboard, refreshDashboardWidget } from './dashboardRun';

const { useConnectionsStore } = await import('@renderer/store/connections.store');
const { useTabsStore } = await import('@renderer/store/tabs.store');
type EditorTab = ReturnType<typeof useTabsStore.getState>['tabs'][number];
const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');

activateRendererExtensions(RENDERER_EXTENSIONS);

const widget = (id: string, sql: string): DashboardWidget =>
  ({
    id,
    title: id,
    type: 'table',
    sql,
    connectionId: 'c1',
    database: 'shop',
    x: 0,
    y: 0,
    w: 4,
    h: 3
  }) as DashboardWidget;

const widgetOf = (id: string) =>
  useDashboardStore.getState().dashboards.d1.widgets.find(w => w.id === id)!;

let runner: DashboardRunner;
let unregister: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ autoOpenSchema: 'off' } as never);
  useConnectionsStore.setState({
    configs: [{ id: 'c1', name: 'Local', dialect: 'postgresql' }] as never,
    states: { c1: { status: 'connected' } } as never
  });
  useTabsStore.setState({
    tabs: [
      {
        id: 'd1',
        title: 'Dash',
        extension: { kind: 'dashboard', payload: {} },
        sql: '',
        connectionId: '',
        database: ''
      },
      { id: 'q1', title: 'Query', sql: '', connectionId: 'c1', database: 'shop' }
    ] as unknown as EditorTab[],
    activeTabId: 'q1'
  });
  useDashboardStore.getState().createDashboard('d1', 'c1', 'shop');
  useDashboardStore.setState(s => ({
    dashboards: {
      ...s.dashboards,
      d1: {
        ...s.dashboards.d1,
        widgets: [widget('w1', 'SELECT 1 AS n'), widget('w2', 'SELECT 2 AS n')]
      }
    }
  }));
  bridge.executeWidget.mockImplementation(async () => ({
    rows: [{ n: 1 }, { n: 2 }, { n: 3 }],
    fields: [{ name: 'n', type: 'int4' }],
    affectedRows: 0,
    executionTimeMs: 3,
    truncated: false,
    totalRows: 3
  }));
  bridge.cancelWidget.mockResolvedValue(true);
  runner = new DashboardRunner();
  unregister = dashboardRunners.register('d1', runner);
});
afterEach(() => {
  unregister();
  runner.dispose();
  vi.useRealTimers();
});

describe('refreshDashboardWidget', () => {
  it('runs one widget through the dashboard’s runner, lands the output on it and fronts the tab', async () => {
    const summary = await refreshDashboardWidget('d1', 'w1');
    expect(summary).toMatchObject({ ok: true, rowCount: 3 });
    expect(bridge.executeWidget).toHaveBeenCalledTimes(1);
    expect(bridge.executeWidget.mock.calls[0][0]).toMatchObject({
      connectionId: 'c1',
      sql: expect.stringContaining('SELECT 1'),
      database: 'shop'
    });
    expect(widgetOf('w1').output?.rows).toHaveLength(3);
    expect(widgetOf('w2').output).toBeFalsy();
    expect(useTabsStore.getState().activeTabId).toBe('d1');
  });

  it('puts the error on the widget and in the summary', async () => {
    bridge.executeWidget.mockRejectedValue(new Error('permission denied'));
    const summary = await refreshDashboardWidget('d1', 'w1');
    expect(summary).toEqual({ ok: false, error: 'permission denied' });
    expect(widgetOf('w1').output?.error).toBe('permission denied');
  });

  it('keeps the read-only guard: a widget that writes does not run', async () => {
    useDashboardStore.setState(s => ({
      dashboards: {
        ...s.dashboards,
        d1: { ...s.dashboards.d1, widgets: [widget('w1', 'DELETE FROM users')] }
      }
    }));
    const summary = await refreshDashboardWidget('d1', 'w1');
    expect(summary.ok).toBe(false);
    expect(bridge.executeWidget).not.toHaveBeenCalled();
  });

  it('says so for a widget that is not there, a widget with no SQL, and a tab that is not a dashboard', async () => {
    expect(await refreshDashboardWidget('d1', 'nope')).toMatchObject({ ok: false });
    useDashboardStore.setState(s => ({
      dashboards: { ...s.dashboards, d1: { ...s.dashboards.d1, widgets: [widget('w1', '  ')] } }
    }));
    expect(await refreshDashboardWidget('d1', 'w1')).toMatchObject({ ok: false, reason: 'empty' });
    expect(await refreshDashboardWidget('q1', 'w1')).toMatchObject({ ok: false, reason: 'no-tab' });
  });

  it('waits for a dashboard that is still opening, then gives up if it never does', async () => {
    unregister();
    const waiting = refreshDashboardWidget('d1', 'w1');
    await Promise.resolve();
    expect(bridge.executeWidget).not.toHaveBeenCalled();
    unregister = dashboardRunners.register('d1', runner);
    expect(await waiting).toMatchObject({ ok: true });

    unregister();
    vi.useFakeTimers();
    const never = refreshDashboardWidget('d1', 'w1');
    await vi.advanceTimersByTimeAsync(9000);
    expect(await never).toMatchObject({ ok: false, error: 'The dashboard did not open.' });
    unregister = dashboardRunners.register('d1', runner);
  });
});

describe('refreshDashboard', () => {
  it('refreshes every widget and reports each', async () => {
    const summary = await refreshDashboard('d1');
    expect(summary.ok).toBe(true);
    expect(summary.widgets.map(w => [w.widgetId, w.ok])).toEqual([
      ['w1', true],
      ['w2', true]
    ]);
    expect(bridge.executeWidget).toHaveBeenCalledTimes(2);
    expect(widgetOf('w2').output?.rows).toHaveLength(3);
  });

  it('is not ok when one widget fails, and still refreshes the rest', async () => {
    bridge.executeWidget.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({
      rows: [],
      fields: [],
      executionTimeMs: 1,
      truncated: false,
      totalRows: 0
    });
    const summary = await refreshDashboard('d1');
    expect(summary.ok).toBe(false);
    expect(summary.widgets.filter(w => w.ok)).toHaveLength(1);
  });

  it('says why when the tab is not a dashboard', async () => {
    expect(await refreshDashboard('q1')).toMatchObject({ ok: false, widgets: [] });
  });
});
