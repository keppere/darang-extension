import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { toNumberOrNull } from '@ext/dashboard/renderer/utils/fieldDisplay';

export function buildPieChartOption(ctx: ChartBuilderContext): echarts.EChartsOption {
  const {
    title,
    effectiveType,
    rows,
    fields,
    labelColumn,
    valueColumn,
    options,
    baseOption,
    getSeriesColor
  } = ctx;

  const labelCol = labelColumn || fields[0]?.name || '';
  const valCol =
    valueColumn || fields.find(f => f.name !== labelCol)?.name || fields[0]?.name || '';

  const isDonut = effectiveType === 'doughnut' || options?.donut;
  const is3D = effectiveType === 'pie3d';

  // ── Inner radius for donut — user configurable (default 40%) ──
  const innerRadius = isDonut ? (options?.donutInnerRadius ?? '40%') : '0%';
  const outerRadius = '70%';

  // ── Label visibility and format ──
  const showLabels = options?.pieShowLabels ?? false;
  const labelFmt = options?.pieLabelFormat ?? 'name+percent';

  const labelFormatter = (params: echarts.DefaultLabelFormatterCallbackParams) => {
    switch (labelFmt) {
      case 'name':
        return params.name;
      case 'value':
        return Number(params.value).toLocaleString();
      case 'percent':
        return `${params.percent?.toFixed(1)}%`;
      case 'name+percent':
      default:
        return `${params.name}\n${params.percent?.toFixed(1)}%`;
    }
  };

  // ── Slice border — GS defaults to 1px separating stroke ──
  const borderWidth = options?.pieBorderWidth ?? (is3D ? 2 : 1);
  const borderColor =
    !options?.pieBorderColor || options.pieBorderColor === 'surface'
      ? 'var(--color-bg-surface)'
      : options.pieBorderColor;

  const slices = rows.flatMap((r, i) => {
    const name = String(r[labelCol] !== undefined ? r[labelCol] : '');
    const value = toNumberOrNull(r[valCol]);
    // A share of a whole is a number from zero up; the rest is counted in the note.
    if (value === null || value < 0) return [];
    return [{ name, value, itemStyle: { color: getSeriesColor(name, i) } }];
  });
  const leftOut = rows.length - slices.length;

  return {
    ...baseOption,
    title:
      leftOut > 0
        ? {
            text: `${leftOut.toLocaleString()} not shown: empty, below zero or no number`,
            left: 'center',
            // Opposite a legend above the chart.
            ...(options?.legend?.placement === 'top' ? { bottom: 0 } : { top: 0 }),
            textStyle: { color: 'var(--color-text-muted)', fontSize: 10, fontWeight: 'normal' }
          }
        : undefined,
    series: [
      {
        name: title,
        type: 'pie' as const,
        radius: isDonut ? [innerRadius, outerRadius] : outerRadius,
        roseType:
          options?.roseType && options.roseType !== 'none'
            ? (options.roseType as 'radius' | 'area')
            : undefined,
        center: ['50%', '45%'],
        avoidLabelOverlap: true,
        itemStyle: {
          borderRadius: is3D ? 8 : 4,
          borderColor,
          borderWidth
        },
        label: {
          show: showLabels,
          formatter: showLabels ? labelFormatter : undefined,
          color: options?.textColor || 'var(--color-text-primary)',
          fontSize: 11
        },
        emphasis: { label: { show: true, fontSize: 12, fontWeight: 'bold' } },
        data: slices
      }
    ]
  };
}
