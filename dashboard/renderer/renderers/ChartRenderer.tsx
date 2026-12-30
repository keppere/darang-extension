import { useMemo, useEffect, useRef, useCallback } from 'react';
import type * as echarts from 'echarts';
import { LogoLoader } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import type { DashboardWidget } from '@shared/types/query.types';
import {
  applyTransformations,
  detectWidgetType,
  calculateLegendStats,
  formatValue
} from '@ext/dashboard/renderer/utils/dashboard';
import { toUnifiedChartDataset } from '../dataset/datasetConverter';
import type { ChartBuilderContext } from './types';
import { buildLineChartOption, buildComboChartOption } from './lineChartBuilder';
import { buildBarChartOption } from './barChartBuilder';
import { buildPieChartOption } from './pieChartBuilder';
import { buildGaugeChartOption } from './gaugeChartBuilder';
import { buildAdvancedChartOption } from './advancedChartBuilder';
import { resolveThemeColors, resolveChartColorPalette } from '@host/renderer/themeColors';
import { StatCardRenderer } from './StatCardRenderer';
import {
  BarGaugeRenderer,
  LogsRenderer,
  TextCardRenderer,
  TableRenderer
} from './TableLogRenderers';

interface Props {
  widget: DashboardWidget;
  theme: 'dark' | 'light';
  isRunning?: boolean;
}

const log = rootLog.child('dashboard:chart');

const ITEM_TOOLTIP_TYPES = new Set([
  'pie',
  'doughnut',
  'pie3d',
  'heatmap',
  'funnel',
  'treemap',
  'radar',
  'gauge',
  'scatter',
  'xy',
  'statetimeline',
  'statushistory'
]);

type EChartsModule = typeof echarts;
let echartsPromise: Promise<EChartsModule> | undefined;

function loadEcharts(): Promise<EChartsModule> {
  if (!echartsPromise) {
    echartsPromise = import('echarts').catch(err => {
      echartsPromise = undefined;
      throw err;
    });
  }
  return echartsPromise;
}

export function ChartRenderer({ widget, theme, isRunning: propIsRunning }: Props) {
  const {
    type,
    options,
    xAxisColumn,
    yAxisColumns,
    labelColumn,
    valueColumn,
    title,
    output,
    isRunning: widgetIsRunning
  } = widget;

  const isRunning = propIsRunning ?? widgetIsRunning;

  const chartRef = useRef<HTMLDivElement>(null);
  const chartInstance = useRef<echarts.ECharts | null>(null);

  // ── Apply Data Transformations Pipeline ───────────────
  const effectiveOutput = useMemo(() => {
    return applyTransformations(output || null, widget.transformations);
  }, [output, widget.transformations]);

  // ── 1. Resolve Effective Chart Type (Auto-Detect Support) ─────
  const effectiveType = useMemo(() => {
    if (type === 'auto') {
      return detectWidgetType(effectiveOutput || null);
    }
    return type;
  }, [type, effectiveOutput]);

  // ── Color palette mapped to theme tokens ──────────────────────
  const chartColors = useMemo(
    () => resolveChartColorPalette(options?.colorPalette),
    [options?.colorPalette]
  );

  // ── Resolve a series/category's display color: explicit override, else palette-by-index ──
  const getSeriesColor = useCallback(
    (key: string, index: number) =>
      options?.seriesColors?.[key] || chartColors[index % chartColors.length],
    [options?.seriesColors, chartColors]
  );

  // ── Prepare centralized Unified Chart Dataset ─────────────────
  const unifiedDataset = useMemo(() => {
    return toUnifiedChartDataset(effectiveOutput || null, {
      xAxisColumn,
      yAxisColumns,
      labelColumn,
      valueColumn
    });
  }, [effectiveOutput, xAxisColumn, yAxisColumns, labelColumn, valueColumn]);

  // ── Prepare data rows ─────────────────────────────────────────
  const rows = useMemo(() => unifiedDataset.sourceRows || [], [unifiedDataset.sourceRows]);
  const fields = useMemo(() => effectiveOutput?.fields || [], [effectiveOutput?.fields]);
  const hasData = rows.length > 0;
  const isChart = [
    'line',
    'smoothline',
    'combo',
    'area',
    'stackedarea',
    'stackedarea100',
    'steppedarea',
    'stackedsteppedarea',
    'stackedsteppedarea100',
    'column',
    'stackedcolumn',
    'stackedcolumn100',
    'bar',
    'stackedbar',
    'stackedbar100',
    'pie',
    'doughnut',
    'pie3d',
    'timeseries',
    'heatmap',
    'histogram',
    'statetimeline',
    'statushistory',
    'scatter',
    'xy',
    'gauge',
    'radar',
    'funnel',
    'treemap',
    'candlestick'
  ].includes(effectiveType);

  // ── ECharts Configuration Builder Dispatcher ──────────────────
  const echartsOption = useMemo(() => {
    if (!hasData || !isChart) return null;

    const font =
      options?.fontFamily && options.fontFamily !== 'default' ? options.fontFamily : undefined;
    const bg =
      options?.backgroundColor && options.backgroundColor !== 'none'
        ? options.backgroundColor
        : 'transparent';

    const legendPlacement = options?.legend?.placement || 'bottom';
    const legendVisible = options?.legend?.show !== false;
    const legendDisplayMode = options?.legend?.displayMode || 'list';
    const legendCalcs = options?.legend?.calcs || [];
    const hasHAxisTitle = !!options?.hAxisTitle;
    const hasVAxisTitle = !!options?.vAxisTitle;
    const unit = widget.fieldConfig?.defaults?.unit || options?.unit;
    const decimals = widget.fieldConfig?.defaults?.decimals;

    let legendFormatter: ((name: string) => string) | undefined = undefined;
    if (legendDisplayMode === 'table' && legendCalcs.length > 0 && rows.length > 0) {
      legendFormatter = (name: string) => {
        const stats = calculateLegendStats(rows as Record<string, unknown>[], name);
        const parts = legendCalcs.map(calc => {
          const val = stats[calc];
          const formatted =
            unit && unit !== 'none'
              ? formatValue(val, unit, decimals)
              : decimals !== undefined
                ? val.toFixed(decimals)
                : val.toLocaleString();
          return `${calc.toUpperCase()}: ${formatted}`;
        });
        return parts.length > 0 ? `${name} (${parts.join(' · ')})` : name;
      };
    }

    // ── Legend geometry: map 4-way placement to ECharts anchors ──
    const legendConfig = legendVisible
      ? {
          show: true,
          // One line with arrows: a legend of 40 names would cover the chart.
          type: 'scroll' as const,
          formatter: legendFormatter,
          orient:
            legendPlacement === 'left' || legendPlacement === 'right'
              ? ('vertical' as const)
              : ('horizontal' as const),
          top: legendPlacement === 'top' ? 0 : undefined,
          bottom: legendPlacement === 'bottom' ? 0 : undefined,
          left: legendPlacement === 'left' ? 0 : undefined,
          right: legendPlacement === 'right' ? 0 : undefined,
          textStyle: {
            color: options?.textColor || 'var(--color-text-secondary)',
            fontFamily: font,
            fontSize: 10
          }
        }
      : { show: false };

    const baseOption: echarts.EChartsOption = {
      color: chartColors,
      backgroundColor: bg,
      textStyle: font ? { fontFamily: font } : undefined,
      tooltip: {
        // Charts without a category axis show the hovered item; 'axis' would show nothing on them.
        trigger: ITEM_TOOLTIP_TYPES.has(effectiveType) ? 'item' : 'axis',
        axisPointer: options?.compareMode ? { type: 'cross' } : undefined,
        backgroundColor: 'var(--color-bg-elevated)',
        borderColor: 'var(--color-border)',
        textStyle: {
          color: 'var(--color-text-primary)',
          fontFamily: font,
          fontSize: 12
        },
        valueFormatter: value => {
          const num = Number(value);
          if (isNaN(num)) return String(value ?? '');
          if (unit && unit !== 'none') return formatValue(num, unit, decimals);
          if (decimals !== undefined) return num.toFixed(decimals);
          return num.toLocaleString();
        }
      },
      legend: legendConfig,
      grid: {
        top: options?.maximize ? 10 : legendVisible && legendPlacement === 'top' ? 45 : 35,
        left: options?.maximize
          ? 10
          : legendVisible && legendPlacement === 'left'
            ? 70
            : hasVAxisTitle
              ? 40
              : '3%',
        right: options?.maximize ? 10 : legendVisible && legendPlacement === 'right' ? 90 : '4%',
        bottom: options?.maximize
          ? 10
          : effectiveType === 'histogram'
            ? 55
            : (legendVisible && legendPlacement === 'bottom' ? 45 : 30) + (hasHAxisTitle ? 22 : 0),
        containLabel: true
      }
    };

    const ctx: ChartBuilderContext = {
      title,
      effectiveType,
      rows,
      fields,
      unifiedDataset,
      xAxisColumn,
      yAxisColumns,
      labelColumn,
      valueColumn,
      options,
      fieldConfig: widget.fieldConfig?.defaults,
      chartColors,
      getSeriesColor,
      baseOption
    };

    // Line / Smoothline / Area / Timeseries / Combo
    if (
      [
        'line',
        'smoothline',
        'timeseries',
        'area',
        'stackedarea',
        'stackedarea100',
        'steppedarea',
        'stackedsteppedarea',
        'stackedsteppedarea100'
      ].includes(effectiveType)
    ) {
      return buildLineChartOption(ctx);
    }

    if (effectiveType === 'combo') {
      return buildComboChartOption(ctx);
    }

    // Column / Bar / Stacked / Histogram
    if (
      [
        'column',
        'stackedcolumn',
        'stackedcolumn100',
        'bar',
        'stackedbar',
        'stackedbar100',
        'histogram'
      ].includes(effectiveType)
    ) {
      return buildBarChartOption(ctx);
    }

    // Pie / Doughnut / Pie3D
    if (['pie', 'doughnut', 'pie3d'].includes(effectiveType)) {
      return buildPieChartOption(ctx);
    }

    // Gauge
    if (effectiveType === 'gauge') {
      return buildGaugeChartOption(ctx);
    }

    // Advanced: Radar, Funnel, Treemap, Candlestick, Heatmap, Scatter, StateTimeline
    return buildAdvancedChartOption(ctx);
  }, [
    hasData,
    isChart,
    options,
    chartColors,
    getSeriesColor,
    effectiveType,
    title,
    rows,
    fields,
    unifiedDataset,
    xAxisColumn,
    yAxisColumns,
    labelColumn,
    valueColumn,
    widget.fieldConfig?.defaults
  ]);

  // ── Initialize & Update ECharts Instance ──────────────────────
  useEffect(() => {
    const node = chartRef.current;
    if (!node || !echartsOption) return;

    let cancelled = false;

    void loadEcharts()
      .then(echarts => {
        if (cancelled || !chartRef.current) return;

        if (!chartInstance.current) {
          chartInstance.current = echarts.init(chartRef.current, theme);
        }

        // Resolve var(--token) colors → concrete values (canvas can't parse CSS vars).
        // Re-resolves on every option/theme change so token swaps stay in sync.
        // Resolving against the chart's own node picks up tokens scoped to its subtree.
        chartInstance.current.setOption(resolveThemeColors(echartsOption, chartRef.current), true);
      })
      .catch(err => {
        if (!cancelled) {
          log.error('Failed to load echarts', { error: errorMessage(err) });
        }
      });

    const handleResize = () => {
      chartInstance.current?.resize();
    };

    window.addEventListener('resize', handleResize);

    const ro = new ResizeObserver(() => {
      chartInstance.current?.resize();
    });
    ro.observe(node);

    return () => {
      cancelled = true;
      window.removeEventListener('resize', handleResize);
      ro.disconnect();
    };
  }, [echartsOption, theme]);

  useEffect(() => {
    return () => {
      chartInstance.current?.dispose();
      chartInstance.current = null;
    };
  }, []);

  // ── Loading state (only show full spinner screen on initial load with no data) ──
  const isInitialLoading = isRunning && (!output || !hasData);
  if (isInitialLoading) {
    return (
      <div className="bg-bg-panel text-text-muted flex h-full w-full flex-col items-center justify-center gap-2 p-4 font-sans text-xs">
        <LogoLoader size={24} />
        <span>Executing query…</span>
      </div>
    );
  }

  // ── TEXT CARD: its own text, or the first value of its query ─────
  if (effectiveType === 'text') {
    return <TextCardRenderer rows={rows} fields={fields} options={options} />;
  }

  // ── Empty / No Data state ─────────────────────────────────────
  if (!output || !hasData) {
    return (
      <div className="bg-bg-panel text-text-muted flex h-full w-full flex-col items-center justify-center gap-2 p-4 font-sans text-xs">
        <span className="opacity-40">
          <svg
            width="32"
            height="32"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M7 16l4-4 4 4" />
            <path d="M17 12l2 2" />
          </svg>
        </span>
        <span>No data returned to visualize</span>
      </div>
    );
  }

  // ── STAT CARD ─────────────────────────────────────────────────
  // 'metric' is an older name a saved widget may carry for the same card.
  if (effectiveType === 'stat' || effectiveType === 'metric') {
    return (
      <StatCardRenderer
        title={title}
        rows={rows}
        fields={fields}
        valueColumn={valueColumn}
        options={options}
        thresholdSteps={widget.fieldConfig?.defaults?.thresholds?.steps}
        mappings={widget.fieldConfig?.defaults?.mappings}
        thresholdMode={widget.fieldConfig?.defaults?.thresholds?.mode}
        chartColors={chartColors}
        theme={theme}
      />
    );
  }

  // ── BAR GAUGE ─────────────────────────────────────────────────
  if (effectiveType === 'bargauge') {
    return (
      <BarGaugeRenderer
        rows={rows}
        fields={fields}
        labelColumn={labelColumn}
        valueColumn={valueColumn}
        options={options}
        fieldConfig={widget.fieldConfig?.defaults}
        getSeriesColor={getSeriesColor}
      />
    );
  }

  // ── LOGS VIEW ─────────────────────────────────────────────────
  if (effectiveType === 'logs') {
    return <LogsRenderer rows={rows} options={options} />;
  }

  // ── DATA TABLE ────────────────────────────────────────────────
  if (effectiveType === 'table') {
    return (
      <TableRenderer
        rows={rows}
        fields={fields}
        options={options}
        mappings={widget.fieldConfig?.defaults?.mappings}
      />
    );
  }

  const borderColorStyle =
    options?.borderColor && options.borderColor !== 'none'
      ? options.borderColor === 'default'
        ? 'var(--color-border)'
        : options.borderColor
      : undefined;

  return (
    <div
      ref={chartRef}
      className="h-full w-full rounded transition-all"
      style={{
        backgroundColor:
          options?.backgroundColor && options.backgroundColor !== 'none'
            ? options.backgroundColor
            : undefined,
        borderColor: borderColorStyle,
        borderWidth: borderColorStyle ? 1 : 0,
        borderStyle: borderColorStyle ? 'solid' : 'none'
      }}
    />
  );
}
