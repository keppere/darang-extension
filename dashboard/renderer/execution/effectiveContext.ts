import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import { isIsoInstant } from '@ext/dashboard/renderer/utils/dashboard';

type Context = Pick<DashboardDocument, 'timeRange' | 'refreshInterval'> & {
  metadata?: Pick<DashboardDocument['metadata'], 'timezone'>;
};

/** A widget's own value wins; otherwise it follows the dashboard. */
export function effectiveTimeRange(
  widget: Pick<DashboardWidget, 'timeRange'>,
  doc?: Context
): string {
  if (widget.timeRange) return widget.timeRange;
  const tr = doc?.timeRange;
  if (tr && !tr.relative && isIsoInstant(tr.from) && isIsoInstant(tr.to)) {
    return `${tr.from}/${tr.to}`;
  }
  return tr?.relative || tr?.from || '1h';
}

export function effectiveRefreshInterval(
  widget: Pick<DashboardWidget, 'refreshInterval'>,
  doc?: Context
): string {
  return widget.refreshInterval || doc?.refreshInterval || 'off';
}

export function effectiveTimezone(doc?: Context): string {
  return doc?.metadata?.timezone || 'local';
}

/** True when the widget carries its own range or refresh and so ignores the dashboard's. */
export function hasWidgetOverrides(
  widget: Pick<DashboardWidget, 'timeRange' | 'refreshInterval'>
): boolean {
  return !!widget.timeRange || !!widget.refreshInterval;
}
