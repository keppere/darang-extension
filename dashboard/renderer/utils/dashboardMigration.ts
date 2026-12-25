import type {
  DashboardDocument,
  DashboardVariable,
  DashboardWidget
} from '@shared/types/query.types';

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

/**
 * Name the connection and database of every widget and query variable that used to inherit them from the dashboard's
 * default. Each keeps running on exactly what it ran on: an empty connection meant the default connection, and an empty
 * database the default database, also on a widget with a connection of its own. On a dashboard that already names its
 * sources an empty database means the connection's own default and stays empty. Pure; never mutates the input.
 */
export function withExplicitSources(doc: DashboardDocument): DashboardDocument {
  const { defaultConnectionId, defaultDatabase, sourcesExplicit } = doc.metadata;
  const fill = <T extends { connectionId?: string; database?: string }>(source: T): T => {
    if (source.connectionId && (source.database || sourcesExplicit)) return source;
    return {
      ...source,
      connectionId: source.connectionId || defaultConnectionId,
      database: source.database || defaultDatabase
    };
  };
  const fillVariable = (variable: DashboardVariable): DashboardVariable =>
    variable.type === 'query' ? fill(variable) : variable;

  const fillWidget = (widget: DashboardWidget): DashboardWidget =>
    widget.source ? widget : fill(widget);

  return {
    ...doc,
    metadata: { ...doc.metadata, sourcesExplicit: true },
    variables: doc.variables?.map(fillVariable),
    widgets: doc.widgets.map(fillWidget)
  };
}
