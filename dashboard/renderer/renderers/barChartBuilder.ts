import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { axisTitleStyle } from './axisTitleStyle';
import { formatAxisCategoryValue, shortenLabel } from './dateFormat';
import { formatValue } from '@ext/dashboard/renderer/utils/dashboard';
import {
  columnNumbers,
  toNumberOrNull,
  valueExtent
} from '@ext/dashboard/renderer/utils/fieldDisplay';
import { thresholdAxisBounds, withThresholds, type ThresholdScale } from './thresholdSeries';

export function buildBarChartOption(ctx: ChartBuilderContext): echarts.EChartsOption | null {
  const {
    effectiveType,
    rows,
    fields,
    xAxisColumn,
    yAxisColumns,
    valueColumn,
    options,
    fieldConfig,
    baseOption,
    getSeriesColor
  } = ctx;

  const unit = fieldConfig?.unit || options?.unit;
  const decimals = fieldConfig?.decimals;

  const isColumnLike = ['column', 'stackedcolumn', 'stackedcolumn100'].includes(effectiveType);

  if (effectiveType === 'histogram') {
    const col = valueColumn || fields[0]?.name || '';
    const values = columnNumbers(rows, col);
    const extent = valueExtent(rows, [col]);
    if (!extent) return null;

    const { min: minVal, max: maxVal } = extent;
    // ── Use user-configured bin count (default 10) ──
    // One value has no range to divide: it is one bar.
    const binCount = maxVal > minVal ? (options?.histogramBins ?? 10) : 1;
    const step = (maxVal - minVal) / binCount || 1;

    const bins = Array.from({ length: binCount }, (_, i) => {
      const start = minVal + i * step;
      const end = start + step;
      return {
        label: maxVal > minVal ? `${start.toFixed(1)}-${end.toFixed(1)}` : String(minVal),
        min: start,
        max: end,
        count: 0
      };
    });

    for (const v of values) {
      for (let i = 0; i < binCount; i++) {
        if (v >= bins[i].min && (v < bins[i].max || (i === binCount - 1 && v <= bins[i].max))) {
          bins[i].count++;
          break;
        }
      }
    }

    return {
      ...baseOption,
      xAxis: {
        type: 'category' as const,
        data: bins.map(b => b.label),
        axisLabel: {
          color: options?.textColor || 'var(--color-text-muted)',
          fontSize: 9,
          rotate: 20
        }
      },
      yAxis: {
        type: options?.logScale ? ('log' as const) : ('value' as const),
        axisLabel: {
          color: options?.textColor || 'var(--color-text-muted)',
          fontSize: 10
        },
        splitLine: {
          show: options?.showGrid !== false,
          lineStyle: {
            color: 'var(--color-border-subtle)',
            type: 'dashed' as const
          }
        }
      },
      series: [
        {
          name: col,
          type: 'bar' as const,
          barWidth: '80%',
          itemStyle: { color: getSeriesColor(col, 0) },
          // ── Show frequency count labels if user enabled ──
          label: {
            show: !!options?.histogramShowLabels,
            position: 'top' as const,
            fontSize: 10,
            color: options?.textColor || 'var(--color-text-muted)'
          },
          data: bins.map(b => b.count)
        }
      ]
    };
  }

  const xCol = xAxisColumn || (fields[0]?.name ?? '');
  const yCols =
    yAxisColumns && yAxisColumns.length > 0
      ? yAxisColumns
      : [fields.find(f => f.name !== xCol)?.name || fields[0]?.name || ''];

  const isStacked =
    ['stackedcolumn', 'stackedcolumn100', 'stackedbar', 'stackedbar100'].includes(effectiveType) ||
    !!options?.stacked;
  const is100Percent = ['stackedcolumn100', 'stackedbar100'].includes(effectiveType);
  const thresholdScale: ThresholdScale = is100Percent ? 'percent' : isStacked ? 'stacked' : 'plain';
  const stepBounds = thresholdAxisBounds(ctx, yCols, thresholdScale);

  // ── Show data labels on all bars when user enables it ──
  const showLabels = !!options?.showDataLabels;
  const defaultLabelPosition =
    effectiveType.includes('bar') && !effectiveType.includes('column') ? 'right' : 'top';
  const labelPosition = isStacked ? 'inside' : options?.dataLabelPosition || defaultLabelPosition;

  const series = yCols.map((col, i) => {
    return {
      name: col,
      type: 'bar' as const,
      barWidth: options?.barWidth ? options.barWidth : undefined,
      stack: isStacked ? 'total' : undefined,
      itemStyle: { color: getSeriesColor(col, i) },
      label: {
        show: isStacked ? true : showLabels,
        position: labelPosition,
        formatter: (params: echarts.DefaultLabelFormatterCallbackParams) => {
          const val = Number(params.value);
          if (val === 0) return '';
          if (is100Percent) return `${val.toFixed(1)}%`;
          if (unit && unit !== 'none') return formatValue(val, unit, decimals);
          if (decimals !== undefined) return val.toFixed(decimals);
          return val.toLocaleString();
        },
        fontSize: 10,
        color: isStacked
          ? 'var(--color-text-on-accent)'
          : options?.textColor || 'var(--color-text-muted)'
      },
      data: rows.map(r => {
        // An empty or non-numeric cell draws no bar, never a bar of zero.
        let finalY = toNumberOrNull(r[col]);

        if (is100Percent && finalY !== null) {
          const rowSum = yCols.reduce((sum, c) => sum + Math.abs(toNumberOrNull(r[c]) ?? 0), 0);
          finalY = rowSum === 0 ? 0 : (finalY / rowSum) * 100;
        }
        return finalY;
      })
    };
  });

  const categoryAxis = {
    type: 'category' as const,
    data: rows.map(r => formatAxisCategoryValue(r[xCol], options?.dateFormat)),
    axisLabel: {
      color: options?.textColor || 'var(--color-text-muted)',
      fontSize: 10,
      rotate: options?.slantLabels ?? 0,
      formatter: (label: string) => shortenLabel(label)
    },
    splitLine: {
      show: options?.showGrid !== false,
      lineStyle: {
        color: 'var(--color-border-subtle)',
        type: 'dashed' as const
      }
    }
  };

  const valueAxis = {
    type: options?.logScale ? ('log' as const) : ('value' as const),
    inverse: !!options?.vAxisInvert,
    splitNumber: options?.gridlineCount || undefined,
    min: options?.min !== undefined ? options.min : stepBounds.min,
    max: is100Percent ? 100 : options?.max !== undefined ? options.max : stepBounds.max,
    axisLabel: {
      color: options?.textColor || 'var(--color-text-muted)',
      fontSize: 10,
      formatter: (val: number) => {
        if (is100Percent) return `${val}%`;
        if (unit && unit !== 'none') return formatValue(val, unit, decimals);
        if (decimals !== undefined) return val.toFixed(decimals);
        return val.toLocaleString();
      }
    },
    splitLine: {
      show: options?.showGrid !== false,
      lineStyle: {
        color: 'var(--color-border-subtle)',
        type: 'dashed' as const
      }
    }
  };

  // ── Axis titles: horizontal axis is xAxis, vertical axis is yAxis ──
  // For column charts x=category/y=value; for bar charts x=value/y=category.
  const nameStyle = {
    nameLocation: 'middle' as const,
    nameTextStyle: axisTitleStyle(options)
  };
  const xAxis = isColumnLike
    ? { ...categoryAxis, name: options?.hAxisTitle || undefined, nameGap: 28, ...nameStyle }
    : { ...valueAxis, name: options?.hAxisTitle || undefined, nameGap: 28, ...nameStyle };
  const yAxis = isColumnLike
    ? { ...valueAxis, name: options?.vAxisTitle || undefined, nameGap: 42, ...nameStyle }
    : { ...categoryAxis, name: options?.vAxisTitle || undefined, nameGap: 42, ...nameStyle };

  return {
    ...baseOption,
    xAxis,
    yAxis,
    series: withThresholds(series, ctx, isColumnLike ? 'yAxis' : 'xAxis', yCols, thresholdScale)
  };
}
