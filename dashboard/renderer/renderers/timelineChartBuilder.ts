import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { formatAxisCategoryValue, formatDateAxisLabel, shortenLabel } from './dateFormat';
import { formatValue } from '@ext/dashboard/renderer/utils/dashboard';
import {
  buildTimelineData,
  contrastText,
  escapeHtml,
  type TimelineData
} from '@ext/dashboard/renderer/utils/timelineData';

interface CoordRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function timelineData(ctx: ChartBuilderContext, mode: 'state' | 'status'): TimelineData {
  const { options, fieldConfig } = ctx;
  const unit = fieldConfig?.unit || options?.unit;
  const decimals = fieldConfig?.decimals;
  return buildTimelineData(
    {
      rows: ctx.rows,
      fieldNames: ctx.fields.map(f => f.name),
      xAxisColumn: ctx.xAxisColumn,
      yAxisColumns: ctx.yAxisColumns,
      valueColumn: ctx.valueColumn,
      options,
      fieldConfig,
      formatValue: raw => {
        const n = typeof raw === 'number' ? raw : null;
        if (n !== null) {
          if (unit && unit !== 'none') return formatValue(n, unit, decimals);
          return decimals !== undefined && !Number.isInteger(n) ? n.toFixed(decimals) : String(n);
        }
        if (raw === null || raw === undefined) return 'null';
        return String(raw);
      },
      paletteColor: ctx.getSeriesColor,
      formatPosition: raw => formatAxisCategoryValue(raw, options?.dateFormat)
    },
    mode
  );
}

/** Whether a value's text is drawn on its region: always, never, or when it fits. */
function showsText(
  mode: 'auto' | 'always' | 'never',
  text: string,
  width: number,
  height: number
): boolean {
  if (mode === 'never') return false;
  if (mode === 'always') return width > 4;
  return width > text.length * 6.2 + 8 && height >= 12;
}

function rectElement(
  shape: CoordRect,
  fill: unknown,
  text: string,
  withText: boolean
): echarts.CustomSeriesRenderItemReturn {
  return {
    type: 'rect',
    shape,
    style: { fill: fill as string },
    ...(withText
      ? {
          textContent: {
            style: {
              text,
              fill: contrastText(fill),
              fontSize: 10,
              overflow: 'truncate',
              width: Math.max(0, shape.width - 4)
            }
          },
          textConfig: { position: 'inside' }
        }
      : {})
  } as echarts.CustomSeriesRenderItemReturn;
}

/**
 * One empty series per value text, so the legend explains the colors (clicking it toggles nothing). None when colors
 * come from threshold steps (a legend of every reading explains nothing) or there are too many values to list.
 */
function legendSeries(ctx: ChartBuilderContext, data: TimelineData): echarts.SeriesOption[] {
  if (ctx.options?.timelineColorMode === 'thresholds') return [];
  return data.legend.map(l => ({
    name: l.text,
    type: 'bar' as const,
    data: [],
    itemStyle: { color: l.color },
    silent: true
  }));
}

function laneAxis(ctx: ChartBuilderContext, lanes: string[]) {
  return {
    type: 'category' as const,
    data: lanes,
    inverse: true,
    axisTick: { show: false },
    axisLine: { show: false },
    axisLabel: {
      color: ctx.options?.textColor || 'var(--color-text-secondary)',
      fontSize: 11,
      formatter: (lane: string) => shortenLabel(lane)
    },
    splitLine: { show: false }
  };
}

function itemTooltip(ctx: ChartBuilderContext, describe: (index: number) => string) {
  const base = (ctx.baseOption.tooltip ?? {}) as echarts.TooltipComponentOption;
  return {
    ...base,
    trigger: 'item' as const,
    axisPointer: undefined,
    formatter: (params: echarts.DefaultLabelFormatterCallbackParams | unknown) => {
      const p = params as { value?: unknown; marker?: string };
      const value = Array.isArray(p.value) ? p.value : [];
      const index = Number(value[value.length - 1]);
      return Number.isInteger(index) ? `${p.marker ?? ''}${describe(index)}` : '';
    }
  };
}

/** Names the values only: the series that draws them all has the widget's title for a name. */
function legendOption(ctx: ChartBuilderContext, values: echarts.SeriesOption[]) {
  const legend = ctx.baseOption.legend as echarts.LegendComponentOption | undefined;
  if (!legend || legend.show === false || values.length === 0) return { show: false };
  return { ...legend, selectedMode: false as const, data: values.map(v => String(v.name)) };
}

// ── STATE TIMELINE ─────────────────────────────────────────────────────────
// State timeline: one lane per value column (or per name in long data), each value drawn as a region from
// its time to the next value's, equal neighbours joined, colored by value mappings, thresholds or the palette.
export function buildStateTimelineOption(ctx: ChartBuilderContext): echarts.EChartsOption | null {
  const { options } = ctx;
  const data = timelineData(ctx, 'state');
  if (data.cells.length === 0) return null;
  const valueLegend = legendSeries(ctx, data);

  const fill = clamp(options?.timelineRowHeight ?? 0.9, 0.1, 1);
  const textMode = options?.timelineShowValues ?? 'auto';
  const isCategory = data.axis === 'category';
  const end = data.cells.reduce((m, c) => Math.max(m, c.end), data.positions[0]);
  const positionText = (pos: number) =>
    data.axis === 'time'
      ? formatDateAxisLabel(new Date(pos), options?.dateFormat)
      : isCategory
        ? (data.positionLabels[pos] ?? '')
        : String(pos);

  const renderItem: echarts.CustomSeriesRenderItem = (params, api) => {
    const lane = Number(api.value(0));
    const start = api.coord([api.value(1), lane]);
    const stop = api.coord([api.value(2), lane]);
    const laneHeight = (api.size?.([0, 1]) as number[] | undefined)?.[1] ?? 20;
    const height = laneHeight * fill;
    const grid = params.coordSys as unknown as CoordRect;
    const x0 = Math.max(start[0], grid.x);
    const x1 = Math.min(stop[0], grid.x + grid.width);
    if (!(x1 > x0)) return { type: 'group', children: [] };
    const cell = data.cells[Number(api.value(3))];
    const shape = { x: x0, y: start[1] - height / 2, width: Math.max(1, x1 - x0 - 1), height };
    return rectElement(
      shape,
      api.visual('color'),
      cell?.text ?? '',
      showsText(textMode, cell?.text ?? '', shape.width, height)
    );
  };

  return {
    ...ctx.baseOption,
    tooltip: itemTooltip(ctx, i => {
      const c = data.cells[i];
      if (!c) return '';
      const to = isCategory && c.end >= data.positions.length ? '' : ` → ${positionText(c.end)}`;
      // Every part is query text, and ECharts writes the tooltip as HTML.
      return `${escapeHtml(data.lanes[c.lane] ?? '')}: <b>${escapeHtml(c.text)}</b><br/>${escapeHtml(positionText(c.start))}${escapeHtml(to)}`;
    }),
    legend: legendOption(ctx, valueLegend),
    xAxis: {
      // Text positions are drawn on a value axis at their index, labelled with their text.
      type: data.axis === 'time' ? ('time' as const) : ('value' as const),
      min: data.positions[0],
      max: end,
      ...(isCategory ? { interval: 1 } : {}),
      axisLabel: {
        color: options?.textColor || 'var(--color-text-muted)',
        fontSize: 10,
        hideOverlap: true,
        formatter: isCategory
          ? (v: number) => (Number.isInteger(v) ? (data.positionLabels[v] ?? '') : '')
          : data.axis === 'time' && options?.dateFormat && options.dateFormat !== 'auto'
            ? (v: number) => formatDateAxisLabel(new Date(v), options.dateFormat)
            : undefined
      },
      splitLine: {
        show: options?.showGrid !== false,
        lineStyle: { color: 'var(--color-border-subtle)', type: 'dashed' as const }
      }
    },
    yAxis: laneAxis(ctx, data.lanes),
    series: [
      {
        name: ctx.title || 'State',
        type: 'custom' as const,
        renderItem,
        encode: { x: [1, 2], y: 0 },
        data: data.cells.map((c, i) => ({
          name: c.text,
          value: [c.lane, c.start, c.end, i],
          itemStyle: { color: c.color }
        }))
      },
      ...valueLegend
    ]
  };
}

// ── STATUS HISTORY ─────────────────────────────────────────────────────────
// Status history: a grid with one row per lane and one column per time, each cell colored by its value.
export function buildStatusHistoryOption(ctx: ChartBuilderContext): echarts.EChartsOption | null {
  const { options } = ctx;
  const data = timelineData(ctx, 'status');
  if (data.cells.length === 0) return null;
  const valueLegend = legendSeries(ctx, data);

  const rowFill = clamp(options?.timelineRowHeight ?? 0.9, 0.1, 1);
  const colFill = clamp(options?.statusColumnWidth ?? 0.9, 0.1, 1);
  const textMode = options?.timelineShowValues ?? 'auto';

  const renderItem: echarts.CustomSeriesRenderItem = (_params, api) => {
    const column = Number(api.value(0));
    const lane = Number(api.value(1));
    const center = api.coord([column, lane]);
    const size = (api.size?.([1, 1]) as number[] | undefined) ?? [20, 20];
    const width = Math.max(1, size[0] * colFill);
    const height = Math.max(1, size[1] * rowFill);
    const cell = data.cells[Number(api.value(2))];
    const shape = { x: center[0] - width / 2, y: center[1] - height / 2, width, height };
    return rectElement(
      shape,
      api.visual('color'),
      cell?.text ?? '',
      showsText(textMode, cell?.text ?? '', width, height)
    );
  };

  return {
    ...ctx.baseOption,
    tooltip: itemTooltip(ctx, i => {
      const c = data.cells[i];
      if (!c) return '';
      return `${escapeHtml(data.lanes[c.lane] ?? '')}: <b>${escapeHtml(c.text)}</b><br/>${escapeHtml(data.positionLabels[c.column] ?? '')}`;
    }),
    legend: legendOption(ctx, valueLegend),
    xAxis: {
      type: 'category' as const,
      data: data.positionLabels,
      axisTick: { show: false },
      axisLabel: {
        color: options?.textColor || 'var(--color-text-muted)',
        fontSize: 10,
        rotate: options?.slantLabels ?? 0,
        hideOverlap: true,
        alignMinLabel: 'left' as const,
        alignMaxLabel: 'right' as const
      },
      splitLine: { show: false }
    },
    yAxis: laneAxis(ctx, data.lanes),
    series: [
      {
        name: ctx.title || 'Status',
        type: 'custom' as const,
        renderItem,
        encode: { x: 0, y: 1 },
        data: data.cells.map((c, i) => ({
          name: c.text,
          value: [c.column, c.lane, i],
          itemStyle: { color: c.color }
        }))
      },
      ...valueLegend
    ]
  };
}
