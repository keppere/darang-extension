import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { formatValue } from '@ext/dashboard/renderer/utils/dashboard';
import { columnNumbers, reduceValues } from '@ext/dashboard/renderer/utils/fieldDisplay';

export function buildGaugeChartOption(ctx: ChartBuilderContext): echarts.EChartsOption {
  const { title, rows, fields, valueColumn, options, fieldConfig, chartColors, baseOption } = ctx;

  const valCol = valueColumn || fields[0]?.name || '';
  // One number from the column's rows; the first row unless a calculation is chosen (what gauges always showed).
  const rawVal = reduceValues(columnNumbers(rows, valCol), options?.valueCalc ?? 'first') ?? 0;
  const min = options?.gaugeMin ?? fieldConfig?.min ?? options?.min ?? 0;
  const max = options?.gaugeMax ?? fieldConfig?.max ?? options?.max ?? 100;

  const unit = fieldConfig?.unit || options?.unit;
  const decimals = fieldConfig?.decimals;

  // ── User-configurable gauge track width (default 12) ──
  const trackWidth = options?.gaugeProgressWidth ?? 12;

  // ── Tick count for axis splits (default 5) ──
  const splitCount = options?.gaugeTickCount ?? 5;

  // ── Gauge style: 'pointer' (classic) vs 'progress' (arc) ──
  const isProgress = (options?.gaugeStyle ?? 'progress') === 'progress';

  // ── Threshold coloring — gradient stops based on threshold steps or min/max thirds ──
  const buildThresholdColor = (): [number, string][] | undefined => {
    if (!options?.gaugeThresholdColoring) return undefined;
    const steps = fieldConfig?.thresholds?.steps;
    const mode = fieldConfig?.thresholds?.mode || 'absolute';
    const range = max - min || 1;

    if (steps && steps.length > 0) {
      const sorted = [...steps].sort((a, b) => {
        const vA = a.value === null ? -Infinity : a.value;
        const vB = b.value === null ? -Infinity : b.value;
        return vA - vB;
      });

      const colorStops: [number, string][] = [];
      for (let i = 0; i < sorted.length; i++) {
        const nextStep = sorted[i + 1];
        const stepColor = sorted[i].color;
        if (!nextStep) {
          colorStops.push([1, stepColor]);
        } else {
          const val = nextStep.value ?? max;
          const ratio = mode === 'percentage' ? val / 100 : (val - min) / range;
          const clamped = Math.max(0, Math.min(1, ratio));
          colorStops.push([clamped, stepColor]);
        }
      }
      if (colorStops.length > 0) return colorStops;
    }

    return [
      [0.33, 'var(--color-success)'],
      [0.66, 'var(--color-warning)'],
      [1, 'var(--color-error)']
    ];
  };

  const axisLineColors = buildThresholdColor();

  return {
    ...baseOption,
    series: [
      {
        type: 'gauge' as const,
        min,
        max,
        splitNumber: splitCount,
        // ── Progress arc always shown; width user-configurable ──
        progress: {
          show: isProgress,
          width: trackWidth,
          itemStyle: {
            color: axisLineColors ? undefined : chartColors[0]
          }
        },
        axisLine: {
          lineStyle: {
            width: trackWidth,
            color: axisLineColors ?? [[1, 'var(--color-border)']]
          }
        },
        axisTick: { show: false },
        // ── Pointer only shown for 'pointer' style ──
        pointer: {
          show: !isProgress,
          length: '70%',
          width: 4,
          itemStyle: { color: chartColors[0] }
        },
        splitLine: {
          length: 8,
          lineStyle: { width: 1, color: 'var(--color-border)' }
        },
        axisLabel: {
          distance: 14,
          color: options?.textColor || 'var(--color-text-muted)',
          fontSize: 10
        },
        anchor: isProgress
          ? { show: false }
          : { show: true, showAbove: true, size: 10, itemStyle: { borderWidth: 2 } },
        title: {
          show: true,
          offsetCenter: [0, '70%'],
          color: options?.textColor || 'var(--color-text-primary)',
          fontSize: 12
        },
        detail: {
          valueAnimation: true,
          fontSize: 22,
          offsetCenter: [0, '35%'],
          color: axisLineColors ? 'auto' : chartColors[0],
          formatter: (value: number) => {
            if (unit && unit !== 'none') return formatValue(value, unit, decimals);
            if (decimals !== undefined) return value.toFixed(decimals);
            return value.toLocaleString();
          }
        },
        data: [{ value: rawVal, name: title || valCol }]
      }
    ],
    // On a small card the scale's numbers would lie under the value.
    media: [
      {
        query: { maxWidth: 200 },
        option: {
          series: [
            {
              axisLabel: { show: false },
              splitLine: { show: false },
              title: { show: false },
              detail: { fontSize: 18, offsetCenter: [0, 0] }
            }
          ]
        }
      },
      // Without this the chart keeps the small look when the card grows again.
      {
        option: {
          series: [
            {
              axisLabel: { show: true },
              splitLine: { show: true },
              title: { show: true },
              detail: { fontSize: 22, offsetCenter: [0, '35%'] }
            }
          ]
        }
      }
    ]
  };
}
