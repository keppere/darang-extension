import type { DashboardWidget } from '@shared/types/query.types';
import { clamp } from '@shared/utils/math';

/** The most rows one run of a widget keeps. */
export function widgetMaxRows({ maxRows }: Pick<DashboardWidget, 'maxRows'>): number {
  const wanted = typeof maxRows === 'number' && Number.isFinite(maxRows) ? maxRows : 10_000;
  return clamp(Math.round(wanted), 1, 100_000);
}
