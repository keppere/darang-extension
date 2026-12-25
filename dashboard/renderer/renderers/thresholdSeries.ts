import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import {
  stackedExtent,
  thresholdMarks,
  valueExtent
} from '@ext/dashboard/renderer/utils/fieldDisplay';

/** How the value axis measures the series: one by one, stacked on each other, or as shares of 100 %. */
export type ThresholdScale = 'plain' | 'stacked' | 'percent';

type Ctx = Pick<ChartBuilderContext, 'rows' | 'options' | 'fieldConfig'>;

/** The extent the value axis covers, as the chart draws the series. */
function plottedRange(
  ctx: Ctx,
  valueColumns: readonly string[],
  scale: ThresholdScale,
  withBounds: boolean
): { min: number; max: number } | null {
  if (scale === 'percent') return { min: 0, max: 100 };
  const bounds = withBounds ? { min: ctx.options?.min, max: ctx.options?.max } : undefined;
  return scale === 'stacked'
    ? stackedExtent(ctx.rows, valueColumns, bounds)
    : valueExtent(ctx.rows, valueColumns, bounds);
}

/**
 * Adds the widget's threshold steps to an axis chart as lines and/or regions (options.thresholdsStyle), carried by the
 * first series. `axis` is the value axis ('yAxis' for columns and lines, 'xAxis' for horizontal bars).
 */
export function withThresholds<T extends echarts.SeriesOption>(
  series: T[],
  ctx: Ctx,
  axis: 'xAxis' | 'yAxis',
  valueColumns: readonly string[],
  scale: ThresholdScale = 'plain'
): T[] {
  const style = ctx.options?.thresholdsStyle;
  if (!style || style === 'off' || series.length === 0) return series;
  const range = plottedRange(ctx, valueColumns, scale, true);
  if (!range) return series;
  const thresholds = ctx.fieldConfig?.thresholds;
  // Percentages are measured against the data; regions of absolute steps fill the axis, which starts at zero.
  const filled =
    scale === 'percent' || thresholds?.mode === 'percentage' || ctx.options?.logScale
      ? range
      : {
          min: ctx.options?.min ?? Math.min(range.min, 0),
          max: ctx.options?.max ?? Math.max(range.max, 0),
          ...thresholdAxisBounds(ctx, valueColumns, scale)
        };
  const marks = thresholdMarks(thresholds, style, axis, filled);
  if (!marks.markLine && !marks.markArea) return series;
  const [first, ...rest] = series;
  return [{ ...first, ...marks } as T, ...rest];
}

/**
 * Value axis bounds that keep threshold steps in sight: a step above (or below) the data would otherwise fall off the
 * chart with nothing saying why. Only for absolute steps that are shown, and only on a side the user left automatic.
 */
export function thresholdAxisBounds(
  ctx: Ctx,
  valueColumns: readonly string[],
  scale: ThresholdScale = 'plain'
): { min?: number; max?: number } {
  const style = ctx.options?.thresholdsStyle;
  const thresholds = ctx.fieldConfig?.thresholds;
  if (!style || style === 'off' || scale === 'percent' || ctx.options?.logScale) return {};
  if (!thresholds || thresholds.mode === 'percentage') return {};
  const values = thresholds.steps.map(s => s.value).filter((v): v is number => v !== null);
  if (values.length === 0) return {};
  const range = plottedRange(ctx, valueColumns, scale, false);
  if (!range) return {};
  const lowest = Math.min(range.min, 0);
  const highest = Math.max(range.max, 0);
  const topStep = Math.max(...values);
  const bottomStep = Math.min(...values);
  const pad = (Math.max(topStep, highest) - Math.min(bottomStep, lowest)) * 0.05;
  const out: { min?: number; max?: number } = {};
  if (ctx.options?.max === undefined && topStep > highest) out.max = topStep + pad;
  if (ctx.options?.min === undefined && bottomStep < lowest) out.min = bottomStep - pad;
  return out;
}
