import type {
  DashboardDocument,
  DashboardWidget,
  GlobalTimeRange
} from '@shared/types/query.types';
import { widgetReferencesVariable } from '@ext/dashboard/renderer/utils/dashboardVariables';
import { isValidAbsoluteRange } from '@ext/dashboard/renderer/utils/dashboard';
import { effectiveRefreshInterval, hasWidgetOverrides } from './effectiveContext';

/**
 * Returns the widgets a change of the dashboard's time range or time zone matters to: those with a query. An extension's
 * source gets neither.
 */
export function queryWidgets(widgets: DashboardWidget[]): DashboardWidget[] {
  return widgets.filter(w => !w.source);
}

/**
 * Returns widgets that do not specify their own time range, meaning they follow the dashboard.
 */
export function widgetsFollowingDashboardTimeRange(widgets: DashboardWidget[]): DashboardWidget[] {
  return queryWidgets(widgets).filter(w => !w.timeRange);
}

/**
 * Returns widgets whose SQL (or targets) reference the given variable name.
 */
export function widgetsReferencingVariable(
  widgets: DashboardWidget[],
  name: string
): DashboardWidget[] {
  // A widget that defines its own variable of this name is not affected by the dashboard's one.
  return widgets.filter(
    w => widgetReferencesVariable(w, name) && !w.variables?.some(v => v.name === name)
  );
}

/**
 * Constructs a GlobalTimeRange descriptor from a time range key (e.g. '1h', '24h', '30d' or absolute interval '<from>/<to>').
 */
export function globalTimeRangeFromKey(key: string): GlobalTimeRange {
  if (isValidAbsoluteRange(key)) {
    const [from, to] = key.split('/');
    return { from, to };
  }
  return {
    from: key,
    to: 'now',
    relative: key
  };
}

/**
 * Returns the largest lastRunAt epoch ms among the widgets, or undefined if none.
 */
export function lastUpdatedAt(widgets: Pick<DashboardWidget, 'lastRunAt'>[]): number | undefined {
  let max: number | undefined;
  for (const w of widgets) {
    if (typeof w.lastRunAt === 'number' && Number.isFinite(w.lastRunAt)) {
      if (max === undefined || w.lastRunAt > max) {
        max = w.lastRunAt;
      }
    }
  }
  return max;
}

/**
 * Returns the count of widgets that override the dashboard time range or refresh interval.
 */
export function overriddenWidgetCount(
  widgets: Pick<DashboardWidget, 'timeRange' | 'refreshInterval'>[]
): number {
  return widgets.filter(hasWidgetOverrides).length;
}

/**
 * Returns each widget with refreshInterval replaced by effectiveRefreshInterval(widget, doc).
 * A derived copy for the refresh timers only: it is never stored or persisted, so a widget that
 * follows the dashboard stays without an override.
 * Preserves the exact object identity of any widget whose interval does not change.
 */
export function refreshWidgets(
  widgets: DashboardWidget[],
  doc?: Pick<DashboardDocument, 'refreshInterval'>
): DashboardWidget[] {
  return widgets.map(w => {
    const nextInterval = effectiveRefreshInterval(w, doc);
    if (w.refreshInterval === nextInterval) {
      return w;
    }
    return { ...w, refreshInterval: nextInterval };
  });
}
