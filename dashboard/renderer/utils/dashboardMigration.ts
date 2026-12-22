import type { DashboardDocument } from '@shared/types/query.types';

/** The version `createDashboard` writes and `migrateDashboardDocument` upgrades to. */
export const CURRENT_DASHBOARD_VERSION = 2;

/**
 * Upgrade a loaded dashboard document to the current version. Pure; never mutates the input.
 *
 * v1 -> v2: the widget config drawer used to persist `timeRange: '1h'` and `refreshInterval: 'off'` on
 * every widget it had ever saved. Version 2 reads a present value as an override of the dashboard's
 * range, so those defaults would stop every widget from following it. A v1 dashboard had no global
 * range, which means `1h` / `off` could only ever be the defaults: clearing exactly those values loses
 * nothing. Any other value stays as an explicit override.
 */
export function migrateDashboardDocument(doc: DashboardDocument): DashboardDocument {
  if (!doc || typeof doc !== 'object') return doc;
  const version = typeof doc.version === 'number' ? doc.version : 1;
  if (version >= CURRENT_DASHBOARD_VERSION) return doc;

  const widgets = (Array.isArray(doc.widgets) ? doc.widgets : []).map(widget => {
    if (!widget || typeof widget !== 'object') return widget;
    const { timeRange, refreshInterval, ...rest } = widget;
    return {
      ...rest,
      ...(timeRange && timeRange !== '1h' ? { timeRange } : {}),
      ...(refreshInterval && refreshInterval !== 'off' ? { refreshInterval } : {})
    };
  });

  return { ...doc, version: CURRENT_DASHBOARD_VERSION, widgets };
}
