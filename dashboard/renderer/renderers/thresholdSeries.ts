import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { thresholdMarks, valueExtent } from '@ext/dashboard/renderer/utils/fieldDisplay';

/**
 * Adds the widget's threshold steps to an axis chart as lines and/or regions (options.thresholdsStyle), carried by the
 * first series. `axis` is the value axis ('yAxis' for columns and lines, 'xAxis' for horizontal bars).
 */
export function withThresholds<T extends echarts.SeriesOption>(
  series: T[],
  ctx: Pick<ChartBuilderContext, 'rows' | 'options' | 'fieldConfig'>,
  axis: 'xAxis' | 'yAxis',
  valueColumns: readonly string[],
  percentScale = false
): T[] {
  const style = ctx.options?.thresholdsStyle;
  if (!style || style === 'off' || series.length === 0) return series;
  const range = percentScale
    ? { min: 0, max: 100 }
    : valueExtent(ctx.rows, valueColumns, { min: ctx.options?.min, max: ctx.options?.max });
  if (!range) return series;
  const marks = thresholdMarks(ctx.fieldConfig?.thresholds, style, axis, range);
  if (!marks.markLine && !marks.markArea) return series;
  const [first, ...rest] = series;
  return [{ ...first, ...marks } as T, ...rest];
}
