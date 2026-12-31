import type { DashboardWidgetOptions } from '@shared/types/query.types';

/** `showLegend` is what the assistant writes; the panel writes `legend.show`, which wins where both are stored. */
export function isLegendShown(options: DashboardWidgetOptions | undefined): boolean {
  return options?.legend?.show ?? options?.showLegend ?? true;
}
