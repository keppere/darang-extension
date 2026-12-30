import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { axisTitleStyle } from './axisTitleStyle';
import { formatAxisCategoryValue, formatDateAxisLabel, toInstant } from './dateFormat';
import { formatValue } from '@ext/dashboard/renderer/utils/dashboard';
import { toNumberOrNull } from '@ext/dashboard/renderer/utils/fieldDisplay';
import { thresholdAxisBounds, withThresholds, type ThresholdScale } from './thresholdSeries';

export function buildLineChartOption(ctx: ChartBuilderContext): echarts.EChartsOption {
  const {
    effectiveType,
    rows,
    fields,
    xAxisColumn,
    yAxisColumns,
    options,
    fieldConfig,
    baseOption,
    getSeriesColor
  } = ctx;

  const unit = fieldConfig?.unit || options?.unit;
  const decimals = fieldConfig?.decimals;

  const xCol = xAxisColumn || (fields[0]?.name ?? '');
  const yCols =
    yAxisColumns && yAxisColumns.length > 0
      ? yAxisColumns
      : [fields.find(f => f.name !== xCol)?.name || fields[0]?.name || ''];

  // A column without a single time gets its values as they are: on a time axis nothing would be drawn.
  const isTimeSeriesAxis =
    effectiveType === 'timeseries' && rows.some(r => toInstant(r[xCol]) !== null);
  const is100Percent = ['stackedarea100', 'stackedsteppedarea100'].includes(effectiveType);

  const isStacked =
    ['stackedarea', 'stackedarea100', 'stackedsteppedarea', 'stackedsteppedarea100'].includes(
      effectiveType
    ) || !!options?.stacked;
  const thresholdScale: ThresholdScale = is100Percent ? 'percent' : isStacked ? 'stacked' : 'plain';
  const stepBounds = thresholdAxisBounds(ctx, yCols, thresholdScale);

  const series = yCols.map((col, i) => {
    const color = getSeriesColor(col, i);
    return {
      name: col,
      type: 'line' as const,
      smooth: ['smoothline'].includes(effectiveType) || !!options?.smooth,
      itemStyle: { color },
      connectNulls: options?.plotNullValues !== false,
      step: ['steppedarea', 'stackedsteppedarea', 'stackedsteppedarea100'].includes(effectiveType)
        ? ('start' as const)
        : undefined,
      stack: isStacked ? 'total' : undefined,
      areaStyle:
        [
          'area',
          'stackedarea',
          'stackedarea100',
          'steppedarea',
          'stackedsteppedarea',
          'stackedsteppedarea100'
        ].includes(effectiveType) || options?.area
          ? { opacity: options?.areaOpacity !== undefined ? options.areaOpacity : 0.15 }
          : undefined,
      showSymbol: options?.showPoints !== false,
      symbol: options?.pointShape || 'circle',
      symbolSize: options?.pointSize !== undefined ? options.pointSize : 6,
      lineStyle: {
        width: options?.lineWidth !== undefined ? options.lineWidth : 2,
        type: options?.lineDashType || 'solid',
        color
      },
      label: {
        show: !!options?.showDataLabels,
        position: options?.dataLabelPosition || 'top',
        fontSize: 10,
        color: options?.textColor || 'var(--color-text-primary)',
        formatter: (params: echarts.DefaultLabelFormatterCallbackParams) => {
          const rawVal = Array.isArray(params.value) ? params.value[1] : params.value;
          const val = Number(rawVal);
          if (isNaN(val) || val === 0) return '';
          if (is100Percent) return `${val.toFixed(1)}%`;
          if (unit && unit !== 'none') return formatValue(val, unit, decimals);
          if (decimals !== undefined) return val.toFixed(decimals);
          return val.toLocaleString();
        }
      },
      data: rows.map(r => {
        // An empty or non-numeric cell is a gap in the line (joined or not by plotNullValues), never a zero.
        let finalY = toNumberOrNull(r[col]);

        if (is100Percent && finalY !== null) {
          const rowSum = yCols.reduce((sum, c) => sum + Math.abs(toNumberOrNull(r[c]) ?? 0), 0);
          finalY = rowSum === 0 ? 0 : (finalY / rowSum) * 100;
        }

        if (isTimeSeriesAxis) {
          return [toInstant(r[xCol]), finalY];
        }
        return finalY;
      })
    };
  });
  const seriesWithThresholds = withThresholds(series, ctx, 'yAxis', yCols, thresholdScale);

  return {
    ...baseOption,
    xAxis: isTimeSeriesAxis
      ? {
          type: 'time' as const,
          name: options?.hAxisTitle || undefined,
          nameLocation: 'middle' as const,
          nameGap: 28,
          nameTextStyle: axisTitleStyle(options),
          axisLabel: {
            color: options?.textColor || 'var(--color-text-muted)',
            fontSize: 10,
            hideOverlap: true,
            rotate: options?.slantLabels || 0,
            formatter:
              options?.dateFormat && options.dateFormat !== 'auto'
                ? (val: number) => formatDateAxisLabel(new Date(val), options.dateFormat)
                : undefined
          },
          axisLine: {
            lineStyle: { color: 'var(--color-border)' }
          },
          splitLine: {
            show: options?.showGrid !== false,
            lineStyle: {
              color: 'var(--color-border-subtle)',
              type: 'dashed' as const
            }
          }
        }
      : {
          type: 'category' as const,
          name: options?.hAxisTitle || undefined,
          nameLocation: 'middle' as const,
          nameGap: 28,
          nameTextStyle: axisTitleStyle(options),
          data: rows.map(r => formatAxisCategoryValue(r[xCol], options?.dateFormat)),
          axisLabel: {
            color: options?.textColor || 'var(--color-text-muted)',
            fontSize: 10,
            rotate: options?.slantLabels || 0
          },
          axisLine: {
            lineStyle: { color: 'var(--color-border)' }
          },
          splitLine: {
            show: options?.showGrid !== false,
            lineStyle: {
              color: 'var(--color-border-subtle)',
              type: 'dashed' as const
            }
          }
        },
    yAxis: {
      type: options?.logScale ? ('log' as const) : ('value' as const),
      name: options?.vAxisTitle || undefined,
      nameLocation: 'middle' as const,
      nameGap: 42,
      nameTextStyle: axisTitleStyle(options),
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
    },
    series: seriesWithThresholds
  };
}

export function buildComboChartOption(ctx: ChartBuilderContext): echarts.EChartsOption {
  const {
    rows,
    fields,
    xAxisColumn,
    yAxisColumns,
    options,
    fieldConfig,
    baseOption,
    getSeriesColor
  } = ctx;

  const unit = fieldConfig?.unit || options?.unit;
  const decimals = fieldConfig?.decimals;

  const xCol = xAxisColumn || (fields[0]?.name ?? '');
  const yCols =
    yAxisColumns && yAxisColumns.length > 0
      ? yAxisColumns
      : [fields.find(f => f.name !== xCol)?.name || fields[0]?.name || ''];

  const stepBounds = thresholdAxisBounds(ctx, yCols);

  const series = yCols.map((col, index) => {
    const comboType = index % 2 === 0 ? ('bar' as const) : ('line' as const);
    const color = getSeriesColor(col, index);
    return {
      name: col,
      type: comboType,
      smooth: !!options?.smooth,
      data: rows.map(r => toNumberOrNull(r[col])),
      showSymbol: comboType === 'line' ? options?.showPoints !== false : undefined,
      symbolSize:
        comboType === 'line'
          ? options?.pointSize !== undefined
            ? options.pointSize
            : 6
          : undefined,
      itemStyle: { color },
      lineStyle:
        comboType === 'line'
          ? { width: options?.lineWidth !== undefined ? options.lineWidth : 2, color }
          : undefined
    };
  });

  return {
    ...baseOption,
    xAxis: {
      type: 'category' as const,
      name: options?.hAxisTitle || undefined,
      nameLocation: 'middle' as const,
      nameGap: 28,
      nameTextStyle: axisTitleStyle(options),
      data: rows.map(r => String(r[xCol] !== undefined ? r[xCol] : '')),
      axisLabel: {
        color: options?.textColor || 'var(--color-text-muted)',
        fontSize: 10
      },
      axisLine: {
        lineStyle: { color: 'var(--color-border)' }
      },
      splitLine: {
        show: options?.showGrid !== false,
        lineStyle: {
          color: 'var(--color-border-subtle)',
          type: 'dashed' as const
        }
      }
    },
    yAxis: {
      type: options?.logScale ? ('log' as const) : ('value' as const),
      name: options?.vAxisTitle || undefined,
      nameLocation: 'middle' as const,
      nameGap: 42,
      nameTextStyle: axisTitleStyle(options),
      inverse: !!options?.vAxisInvert,
      splitNumber: options?.gridlineCount || undefined,
      min: options?.min !== undefined ? options.min : stepBounds.min,
      max: options?.max !== undefined ? options.max : stepBounds.max,
      axisLabel: {
        color: options?.textColor || 'var(--color-text-muted)',
        fontSize: 10,
        formatter: (val: number) => {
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
    },
    series: withThresholds(series, ctx, 'yAxis', yCols)
  };
}
