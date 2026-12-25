import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import {
  cancelWidgetQuery,
  connectHostConnection,
  executeWidgetQuery,
  getHostConnection,
  isHostConnectionConnected
} from '@host/renderer/query';
import {
  focusHostTab,
  getActiveHostTabId,
  getHostDocumentTab
} from '@host/renderer/cloudDocuments';
import type { DashboardRunner } from '@ext/dashboard/renderer/execution/DashboardRunner';
import {
  runWidget,
  type RunResult,
  type WidgetRunContext,
  type WidgetRunDeps
} from '@ext/dashboard/renderer/execution/executeWidget';
import { effectiveTimeRange } from '@ext/dashboard/renderer/execution/effectiveContext';
import type { DashboardWidget } from '@shared/types/query.types';
import { createMountRegistry, type RunSummary } from '@host/renderer/query';

/**
 * Refreshing a dashboard's widgets. `runDashboardWidget` is the body of `DashboardEditor`'s
 * `executeWidgetQuery`, lifted out so the editor's buttons, its timers and the runtime share it.
 *
 * Route: the runner registry. A dashboard's concurrency limit, timeout and "a newer run of this
 * widget supersedes the old one" rules live in a `DashboardRunner` that the mounted
 * `DashboardEditor` owns (created and disposed with the tab). The runtime therefore activates the
 * tab (which mounts the dashboard, a pinned kind), waits for the editor to register its runner in
 * `dashboardRunners`, and runs through it, so a refresh from code and one from the toolbar queue
 * and supersede each other correctly. Output and errors land in the dashboard store.
 *
 * Widgets only run read-only SQL (`assessWidgetSql`), so there is no destructive-run confirmation
 * to apply here; that guard is inside `runWidget`, which both paths call.
 */
export const dashboardRunners = createMountRegistry<DashboardRunner>();

/** Run one widget of the dashboard in tab `tabId` through `runner`. */
export function runDashboardWidget(
  runner: DashboardRunner,
  tabId: string,
  widget: DashboardWidget
): Promise<RunResult> {
  const latestDoc = useDashboardStore.getState().dashboards[tabId];

  const deps: WidgetRunDeps = {
    runner,
    getConnectionConfig: id => getHostConnection(id),
    isConnected: id => isHostConnectionConnected(id),
    connect: async id => {
      const state = await connectHostConnection(id);
      if (state.status !== 'connected') {
        throw new Error(state.error || 'Connection failed.');
      }
    },
    executeWidget: executeWidgetQuery,
    cancelQuery: cancelWidgetQuery,
    setRunning: (widgetId, running) => {
      useDashboardStore.getState().setWidgetRunning(tabId, widgetId, running);
    },
    setOutput: (widgetId, output) => {
      useDashboardStore.getState().setWidgetOutput(tabId, widgetId, output);
    },
    setError: (widgetId, message) => {
      useDashboardStore.getState().setWidgetError(tabId, widgetId, message);
    }
  };

  const ctx: WidgetRunContext = {
    variables: latestDoc?.variables,
    timeRange: effectiveTimeRange({}, latestDoc),
    timezone: latestDoc?.metadata?.timezone
  };

  return runWidget(deps, widget, ctx);
}

function summarizeWidgetRun(result: RunResult): RunSummary {
  switch (result.status) {
    case 'ok':
      return {
        ok: true,
        rowCount: result.value.rows.length,
        affectedRows: result.value.affectedRows
      };
    case 'error':
      return { ok: false, error: result.error.message };
    case 'timeout':
      return { ok: false, error: 'The widget timed out.' };
    case 'superseded':
      return { ok: false, error: 'A newer refresh of this widget replaced this one.' };
    case 'skipped':
      return result.reason === 'missing_source'
        ? { ok: false, error: 'The extension this widget takes its rows from is not running.' }
        : { ok: false, reason: 'empty', error: 'The widget has no SQL.' };
  }
}

/** Bring the dashboard to the front and get its runner, or say why not. */
async function runnerFor(
  tabId: string
): Promise<{ runner: DashboardRunner } | { error: RunSummary }> {
  const tab = getHostDocumentTab(tabId);
  if (tab?.extension?.kind !== 'dashboard') {
    return { error: { ok: false, reason: 'no-tab', error: 'That tab is not a dashboard.' } };
  }
  if (getActiveHostTabId() !== tabId) focusHostTab(tabId);
  const runner = await dashboardRunners.whenMounted(tabId);
  if (!runner) return { error: { ok: false, error: 'The dashboard did not open.' } };
  return { runner };
}

/** Refresh one widget and say how it went (the widget's output is in the dashboard store). */
export async function refreshDashboardWidget(tabId: string, widgetId: string): Promise<RunSummary> {
  const found = await runnerFor(tabId);
  if ('error' in found) return found.error;
  const widget = useDashboardStore
    .getState()
    .dashboards[tabId]?.widgets.find(w => w.id === widgetId);
  if (!widget) return { ok: false, error: 'That widget is not on the dashboard.' };
  return summarizeWidgetRun(await runDashboardWidget(found.runner, tabId, widget));
}

export interface DashboardRefreshSummary {
  /** True when every widget refreshed. */
  ok: boolean;
  widgets: Array<{ widgetId: string } & RunSummary>;
  error?: string;
}

/** Refresh every widget of the dashboard (the toolbar's Refresh all). */
export async function refreshDashboard(tabId: string): Promise<DashboardRefreshSummary> {
  const found = await runnerFor(tabId);
  if ('error' in found) return { ok: false, widgets: [], error: found.error.error };
  const widgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
  const results = await Promise.all(
    widgets.map(async w => ({
      widgetId: w.id,
      ...summarizeWidgetRun(await runDashboardWidget(found.runner, tabId, w))
    }))
  );
  return { ok: results.every(r => r.ok), widgets: results };
}
