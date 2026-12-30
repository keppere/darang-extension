import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { axisTitleStyle } from './axisTitleStyle';
import { formatAxisCategoryValue, shortenLabel } from './dateFormat';
import { formatValue } from '@ext/dashboard/renderer/utils/dashboard';
import { toNumberOrNull } from '@ext/dashboard/renderer/utils/fieldDisplay';
import { buildStateTimelineOption, buildStatusHistoryOption } from './timelineChartBuilder';

/** The words of a column name: `openPrice`, `open_price` and `Open Price` all hold "open". */
function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Words that make a column a moment, not a price: an exchange's `close_time` is when the candle closed. */
const TIME_WORDS = ['time', 'timestamp', 'ts', 'date', 'datetime', 'at'];

/**
 * The column a candlestick reads a price from: the one the user picked; else, leaving out the x column, the first whose
 * whole name is one of the words ("open", "Open"); else the first whose name holds one of them as a word (whole words,
 * so "flow" is not a low and "disclosed" is not a close) and is not a time; else the column at the fallback index.
 */
export function candleColumn(
  names: readonly string[],
  picked: string | undefined,
  words: readonly string[],
  fallbackIndex: number,
  xCol = ''
): string {
  if (picked && names.includes(picked)) return picked;
  const candidates = names.filter(n => n !== xCol);
  const exact = candidates.find(n => {
    const nw = nameWords(n);
    return nw.length === 1 && words.includes(nw[0]);
  });
  if (exact) return exact;
  const similar = candidates.find(n => {
    const nw = nameWords(n);
    return nw.some(w => words.includes(w)) && !nw.some(w => TIME_WORDS.includes(w));
  });
  return similar ?? names[fallbackIndex] ?? '';
}

// ── Heatmap color scheme presets ─────────────────────────────────────────────
const HEATMAP_SCHEMES: Record<string, string[]> = {
  default: [
    'var(--color-bg-surface)',
    'var(--color-accent)',
    'var(--color-success)',
    'var(--color-warning)',
    'var(--color-error)'
  ],
  cool: ['#0d1b2a', '#1b4f72', '#2e86c1', '#85c1e9', '#d6eaf8'],
  warm: ['#1c0a00', '#7b241c', '#cb4335', '#f1948a', '#fce4e4'],
  greens: ['#0a1628', '#0b5345', '#117a65', '#52be80', '#d4efdf'],
  reds: ['#1c1c1c', '#641e16', '#c0392b', '#e74c3c', '#fadbd8'],
  blues: ['#0a0f1c', '#154360', '#1a5276', '#2980b9', '#d6eaf8'],
  spectral: [
    '#9e0142',
    '#d53e4f',
    '#f46d43',
    '#fdae61',
    '#ffffbf',
    '#abdda4',
    '#66c2a5',
    '#3288bd',
    '#5e4fa2'
  ]
};

export function buildAdvancedChartOption(ctx: ChartBuilderContext): echarts.EChartsOption | null {
  const {
    title,
    effectiveType,
    rows,
    fields,
    xAxisColumn,
    yAxisColumns,
    labelColumn,
    valueColumn,
    options,
    fieldConfig,
    getSeriesColor,
    baseOption
  } = ctx;

  const unit = fieldConfig?.unit || options?.unit;
  const decimals = fieldConfig?.decimals;

  // ── RADAR CHART ──────────────────────────────────────────────────────────
  if (effectiveType === 'radar') {
    const xCol = xAxisColumn || (fields[0]?.name ?? '');
    const yCols =
      yAxisColumns && yAxisColumns.length > 0
        ? yAxisColumns
        : [fields.find(f => f.name !== xCol)?.name || fields[0]?.name || ''];

    const maxVals = yCols.map(col => {
      const vals = rows.map(r => Number(r[col]) || 0);
      return Math.max(...vals, 1) * 1.1;
    });

    const indicator = yCols.map((col, idx) => ({
      name: col,
      max: maxVals[idx],
      color: options?.textColor || 'var(--color-text-primary)'
    }));

    // ── radarShape: 'polygon' (default) or 'circle' ──
    const shape = options?.radarShape ?? 'polygon';
    // ── radarFillOpacity: how opaque the filled area is (0–1, default 0.15) ──
    const fillOpacity = options?.radarFillOpacity ?? 0.15;
    // ── radarShowSymbols: whether to show dot markers at data points (default: true, matching UI) ──
    const showSymbols = options?.radarShowSymbols !== false;

    return {
      ...baseOption,
      radar: {
        shape,
        indicator,
        // Room for the lowest name above the legend.
        center: ['50%', '46%'],
        radius: '58%',
        axisName: {
          color: options?.textColor || 'var(--color-text-muted)'
        },
        splitArea: {
          show: true,
          areaStyle: {
            color: ['var(--color-bg-surface)', 'var(--color-bg-panel)']
          }
        }
      },
      series: [
        {
          name: title,
          type: 'radar' as const,
          symbol: showSymbols ? 'circle' : 'none',
          symbolSize: showSymbols ? 5 : 0,
          areaStyle: {
            opacity: fillOpacity
          },
          data: rows.map((r, rowIdx) => {
            const name = formatAxisCategoryValue(r[xCol], options?.dateFormat);
            const color = getSeriesColor(name, rowIdx);
            return {
              name,
              value: yCols.map(col => Number(r[col]) || 0),
              itemStyle: { color },
              lineStyle: { color },
              areaStyle: { color, opacity: fillOpacity }
            };
          })
        }
      ]
    };
  }

  // ── FUNNEL CHART ─────────────────────────────────────────────────────────
  if (effectiveType === 'funnel') {
    const labelCol = labelColumn || fields[0]?.name || '';
    const valCol =
      valueColumn || fields.find(f => f.name !== labelCol)?.name || fields[0]?.name || '';

    // ── funnelSort: 'descending' | 'ascending' | 'none' ──
    const funnelSort = options?.funnelSort ?? 'descending';
    // ── funnelLabelPosition: 'inside' | 'left' | 'right' ──
    const labelPosition = options?.funnelLabelPosition ?? 'inside';
    // ── funnelGap: space between funnel segments (px, default 2) ──
    const funnelGap = options?.funnelGap ?? 2;

    const labelColor =
      labelPosition === 'inside'
        ? 'var(--color-text-on-accent)'
        : options?.textColor || 'var(--color-text-primary)';

    return {
      ...baseOption,
      series: [
        {
          name: title,
          type: 'funnel' as const,
          left: '10%',
          top: '10%',
          bottom: '10%',
          width: '80%',
          min: 0,
          minSize: '0%',
          maxSize: '100%',
          sort: funnelSort as 'descending' | 'ascending' | 'none',
          gap: funnelGap,
          label: {
            show: true,
            position: labelPosition as 'inside' | 'left' | 'right',
            color: labelColor
          },
          itemStyle: {
            borderColor: 'var(--color-bg-surface)',
            borderWidth: 1
          },
          data: rows.map((r, i) => {
            const name = String(r[labelCol] !== undefined ? r[labelCol] : '');
            return {
              name,
              value: Number(r[valCol]) || 0,
              itemStyle: { color: getSeriesColor(name, i) }
            };
          })
        }
      ]
    };
  }

  // ── TREEMAP CHART ────────────────────────────────────────────────────────
  if (effectiveType === 'treemap') {
    const labelCol = labelColumn || fields[0]?.name || '';
    const valCol =
      valueColumn || fields.find(f => f.name !== labelCol)?.name || fields[0]?.name || '';

    // ── treemapVisibleMin: minimum value threshold to render a tile (default 300) ──
    const visibleMin = options?.treemapVisibleMin ?? 300;
    // ── treemapShowLabels: show/hide tile labels ──
    const showLabels = options?.treemapShowLabels ?? true;
    // ── treemapBorderWidth: tile border thickness ──
    const borderWidth = options?.treemapBorderWidth ?? 1;

    return {
      ...baseOption,
      legend: { show: false },
      series: [
        {
          name: title,
          type: 'treemap' as const,
          visibleMin,
          // The levels to go back to: there is one, named like the widget.
          breadcrumb: { show: false },
          label: {
            show: showLabels,
            formatter: (params: echarts.DefaultLabelFormatterCallbackParams) => {
              const val = Number(params.value);
              const valStr =
                unit && unit !== 'none'
                  ? formatValue(val, unit, decimals)
                  : decimals !== undefined
                    ? val.toFixed(decimals)
                    : val.toLocaleString();
              return `${params.name}: ${valStr}`;
            }
          },
          itemStyle: {
            borderColor: 'var(--color-bg-panel)',
            borderWidth,
            gapWidth: borderWidth
          },
          data: rows.map((r, i) => {
            const name = String(r[labelCol] !== undefined ? r[labelCol] : '');
            return {
              name,
              value: Number(r[valCol]) || 0,
              itemStyle: { color: getSeriesColor(name, i) }
            };
          })
        }
      ]
    };
  }

  // ── CANDLESTICK CHART ────────────────────────────────────────────────────
  if (effectiveType === 'candlestick') {
    const names = fields.map(f => f.name);
    const xCol = xAxisColumn || (names[0] ?? '');
    const openCol = candleColumn(names, options?.candleOpenColumn, ['open', 'o'], 1, xCol);
    const closeCol = candleColumn(names, options?.candleCloseColumn, ['close', 'c'], 2, xCol);
    const lowCol = candleColumn(names, options?.candleLowColumn, ['low', 'min', 'l'], 3, xCol);
    const highCol = candleColumn(names, options?.candleHighColumn, ['high', 'max', 'h'], 4, xCol);
    const volumeCol = candleColumn(
      names,
      options?.candleVolumeColumn,
      ['volume', 'vol', 'v'],
      -1,
      xCol
    );
    const showVolume = !!options?.candleShowVolume && volumeCol !== '';

    // ── User-configurable candle colors ──
    const upColor = options?.candleUpColor || 'var(--color-success)';
    const downColor = options?.candleDownColor || 'var(--color-error)';
    const wickColor = options?.candleWickColor || undefined; // fall back to same as body

    const categories = rows.map(r => formatAxisCategoryValue(r[xCol], options?.dateFormat));
    const ohlc = rows.map(r => [
      toNumberOrNull(r[openCol]),
      toNumberOrNull(r[closeCol]),
      toNumberOrNull(r[lowCol]),
      toNumberOrNull(r[highCol])
    ]);
    const axisLabel = {
      color: options?.textColor || 'var(--color-text-muted)',
      fontSize: 10
    };
    const priceFormatter = (val: number) => {
      if (unit && unit !== 'none') return formatValue(val, unit, decimals);
      if (decimals !== undefined) return val.toFixed(decimals);
      return val.toLocaleString();
    };
    const baseGrid = (baseOption.grid ?? {}) as Record<string, unknown>;

    const candleSeries: echarts.SeriesOption = {
      name: 'Price',
      type: 'candlestick' as const,
      itemStyle: {
        color: upColor,
        color0: downColor,
        borderColor: wickColor || upColor,
        borderColor0: wickColor || downColor
      },
      data: ohlc
    };

    if (!showVolume) {
      return {
        ...baseOption,
        legend: { show: false },
        xAxis: {
          type: 'category' as const,
          data: categories,
          axisLabel,
          splitLine: { show: options?.showGrid !== false }
        },
        yAxis: {
          type: 'value' as const,
          scale: true,
          axisLabel: { ...axisLabel, formatter: priceFormatter },
          splitLine: { show: options?.showGrid !== false }
        },
        series: [candleSeries]
      };
    }

    // ── Volume: a second grid under the candles, bars colored by the candle's direction ──
    return {
      ...baseOption,
      grid: [
        { ...baseGrid, bottom: '30%' },
        { ...baseGrid, top: '74%' }
      ],
      xAxis: [
        {
          type: 'category' as const,
          data: categories,
          axisLabel: { show: false },
          splitLine: { show: options?.showGrid !== false }
        },
        {
          type: 'category' as const,
          gridIndex: 1,
          data: categories,
          axisLabel
        }
      ],
      yAxis: [
        {
          type: 'value' as const,
          scale: true,
          axisLabel: { ...axisLabel, formatter: priceFormatter },
          splitLine: { show: options?.showGrid !== false }
        },
        {
          type: 'value' as const,
          gridIndex: 1,
          splitNumber: 2,
          axisLabel: {
            ...axisLabel,
            formatter: (v: number) => formatValue(v, 'short', 1)
          },
          splitLine: { show: false }
        }
      ],
      series: [
        candleSeries,
        {
          name: volumeCol,
          type: 'bar' as const,
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: rows.map((r, i) => {
            const [open, close] = ohlc[i];
            const rising = (close ?? 0) >= (open ?? 0);
            return {
              value: toNumberOrNull(r[volumeCol]),
              itemStyle: { color: rising ? upColor : downColor, opacity: 0.5 }
            };
          })
        }
      ]
    };
  }

  // ── HEATMAP CHART ────────────────────────────────────────────────────────
  if (effectiveType === 'heatmap') {
    const xCol = xAxisColumn || (fields[0]?.name ?? '');
    const yCol =
      yAxisColumns && yAxisColumns[0]
        ? yAxisColumns[0]
        : fields.find(f => f.name !== xCol)?.name || fields[1]?.name || '';
    const valCol =
      valueColumn ||
      fields.find(f => f.name !== xCol && f.name !== yCol)?.name ||
      fields[2]?.name ||
      fields[0]?.name ||
      '';

    const xLabel = (r: Record<string, unknown>) =>
      formatAxisCategoryValue(r[xCol], options?.dateFormat);
    const xCategories = Array.from(new Set(rows.map(xLabel)));
    const yCategories = Array.from(new Set(rows.map(r => String(r[yCol] || ''))));

    const heatmapData: [number, number, number][] = [];
    let maxDataVal = 0;

    rows.forEach(r => {
      const xIdx = xCategories.indexOf(xLabel(r));
      const yIdx = yCategories.indexOf(String(r[yCol] || ''));
      const val = Number(r[valCol]) || 0;
      if (val > maxDataVal) maxDataVal = val;
      if (xIdx !== -1 && yIdx !== -1) {
        heatmapData.push([xIdx, yIdx, val]);
      }
    });

    // ── heatmapMinValue / heatmapMaxValue: override auto min/max ──
    const heatMin = options?.heatmapMinValue ?? 0;
    const heatMax = options?.heatmapMaxValue ?? (maxDataVal || 100);

    // ── heatmapColorScheme: pick from preset palettes ──
    const scheme = options?.heatmapColorScheme ?? 'default';
    const inRangeColors = HEATMAP_SCHEMES[scheme] || HEATMAP_SCHEMES.default;

    // ── heatmapShowLabels: show the value number inside each cell ──
    const showCellLabels = options?.heatmapShowLabels ?? rows.length < 50;

    return {
      ...baseOption,
      // The scale of colors is this chart's legend, and needs the room beneath the axis.
      legend: { show: false },
      grid: { ...(baseOption.grid as echarts.GridComponentOption), bottom: 72 },
      visualMap: {
        min: heatMin,
        max: heatMax,
        calculable: true,
        orient: 'horizontal' as const,
        left: 'center',
        bottom: 0,
        textStyle: {
          color: options?.textColor || 'var(--color-text-muted)'
        },
        inRange: {
          color: inRangeColors
        }
      },
      xAxis: {
        type: 'category' as const,
        data: xCategories,
        splitArea: { show: true },
        axisLabel: {
          color: options?.textColor || 'var(--color-text-muted)',
          fontSize: 10
        }
      },
      yAxis: {
        type: 'category' as const,
        data: yCategories,
        splitArea: { show: true },
        axisLabel: {
          color: options?.textColor || 'var(--color-text-muted)',
          fontSize: 10,
          formatter: (label: string) => shortenLabel(label)
        }
      },
      series: [
        {
          name: title,
          type: 'heatmap' as const,
          data: heatmapData,
          label: {
            show: showCellLabels,
            color: options?.textColor || 'var(--color-text-primary)',
            fontSize: 10
          }
        }
      ]
    };
  }

  // ── XY / SCATTER CHART ───────────────────────────────────────────────────
  if (['scatter', 'xy'].includes(effectiveType)) {
    const xCol = xAxisColumn || (fields[0]?.name ?? '');
    const yCols =
      yAxisColumns && yAxisColumns.length > 0
        ? yAxisColumns
        : [fields.find(f => f.name !== xCol)?.name || fields[0]?.name || ''];

    // ── scatterBubbleSizeColumn: use a third column to drive bubble size ──
    const bubbleSizeCol = options?.scatterBubbleSizeColumn || null;
    // ── scatterBubbleScale: multiplier for bubble radii (default 1) ──
    const bubbleScale = options?.scatterBubbleScale ?? 1;
    // ── Base symbol size (used when no bubble column) ──
    const baseSize = options?.pointSize !== undefined ? options.pointSize : 8;

    // Pre-compute max bubble value for normalization
    let maxBubbleVal = 1;
    if (bubbleSizeCol) {
      rows.forEach(r => {
        const v = Math.abs(Number(r[bubbleSizeCol]) || 0);
        if (v > maxBubbleVal) maxBubbleVal = v;
      });
    }

    const series: echarts.SeriesOption[] = yCols.map((col, colIdx) => {
      const symbolSizeFn: echarts.ScatterSeriesOption['symbolSize'] = bubbleSizeCol
        ? dataItem => {
            const bv = Math.abs(Number(dataItem[2]) || 0);
            return Math.max(4, (bv / maxBubbleVal) * 40 * bubbleScale);
          }
        : baseSize;

      const data = rows.map(r => {
        const base: number[] = [Number(r[xCol]) || 0, Number(r[col]) || 0];
        if (bubbleSizeCol) base.push(Number(r[bubbleSizeCol]) || 0);
        return base;
      });

      return {
        name: col,
        type: 'scatter' as const,
        symbolSize: symbolSizeFn,
        itemStyle: { color: getSeriesColor(col, colIdx) },
        data
      };
    });

    // ── scatterRegressionLine: add a fitted trend line ──
    if (options?.scatterRegressionLine && yCols.length > 0) {
      const col = yCols[0];
      const pts = rows
        .map(r => ({ x: Number(r[xCol]) || 0, y: Number(r[col]) || 0 }))
        .filter(p => !isNaN(p.x) && !isNaN(p.y));

      // ── scatterTrendlineType: linear | exponential | logarithmic | power ──
      const trendType = options?.scatterTrendlineType ?? 'linear';

      if (pts.length >= 2) {
        // Fit y = f(x) by least-squares on a linearized form per model, then
        // sample the fitted curve across the x-range so curves render smoothly.
        const n = pts.length;

        // Transform helpers for each model's linearization.
        //  linear:      y = a + b·x
        //  exponential: y = a·e^(b·x)      → ln y = ln a + b·x
        //  logarithmic: y = a + b·ln x     → y = a + b·(ln x)
        //  power:       y = a·x^b          → ln y = ln a + b·ln x
        type Fit = { predict: (x: number) => number } | null;

        const linReg = (xs: number[], ys: number[]) => {
          const sx = xs.reduce((a, v) => a + v, 0);
          const sy = ys.reduce((a, v) => a + v, 0);
          const sxy = xs.reduce((a, v, i) => a + v * ys[i], 0);
          const sxx = xs.reduce((a, v) => a + v * v, 0);
          const b = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1);
          const a = (sy - b * sx) / n;
          return { a, b };
        };

        let fit: Fit = null;
        if (trendType === 'linear') {
          const { a, b } = linReg(
            pts.map(p => p.x),
            pts.map(p => p.y)
          );
          fit = { predict: x => a + b * x };
        } else if (trendType === 'exponential') {
          const valid = pts.filter(p => p.y > 0);
          if (valid.length >= 2) {
            const { a, b } = linReg(
              valid.map(p => p.x),
              valid.map(p => Math.log(p.y))
            );
            fit = { predict: x => Math.exp(a) * Math.exp(b * x) };
          }
        } else if (trendType === 'logarithmic') {
          const valid = pts.filter(p => p.x > 0);
          if (valid.length >= 2) {
            const { a, b } = linReg(
              valid.map(p => Math.log(p.x)),
              valid.map(p => p.y)
            );
            fit = { predict: x => a + b * Math.log(x) };
          }
        } else if (trendType === 'power') {
          const valid = pts.filter(p => p.x > 0 && p.y > 0);
          if (valid.length >= 2) {
            const { a, b } = linReg(
              valid.map(p => Math.log(p.x)),
              valid.map(p => Math.log(p.y))
            );
            fit = { predict: x => Math.exp(a) * Math.pow(x, b) };
          }
        }

        if (fit) {
          const xVals = pts.map(p => p.x);
          const xMin = Math.min(...xVals);
          const xMax = Math.max(...xVals);
          // Linear needs only 2 endpoints; curved models sampled at 40 steps.
          const steps = trendType === 'linear' ? 1 : 40;
          const lineData: [number, number][] = [];
          for (let i = 0; i <= steps; i++) {
            const x = xMin + ((xMax - xMin) * i) / steps;
            lineData.push([x, fit.predict(x)]);
          }

          series.push({
            name: 'Trend',
            type: 'line' as const,
            smooth: trendType !== 'linear',
            showSymbol: false,
            lineStyle: {
              color: 'var(--color-warning)',
              type: 'dashed',
              width: 1.5
            },
            data: lineData
          });
        }
      }
    }

    return {
      ...baseOption,
      xAxis: {
        type: 'value' as const,
        name: options?.hAxisTitle || undefined,
        nameLocation: 'middle' as const,
        nameGap: 28,
        nameTextStyle: axisTitleStyle(options),
        min: options?.min !== undefined ? options.min : undefined,
        max: options?.max !== undefined ? options.max : undefined,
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
      yAxis: {
        type: options?.logScale ? ('log' as const) : ('value' as const),
        name: options?.vAxisTitle || undefined,
        nameLocation: 'middle' as const,
        nameGap: 42,
        nameTextStyle: axisTitleStyle(options),
        inverse: !!options?.vAxisInvert,
        splitNumber: options?.gridlineCount || undefined,
        min: options?.min !== undefined ? options.min : undefined,
        max: options?.max !== undefined ? options.max : undefined,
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
      series
    };
  }

  // ── STATE TIMELINE / STATUS HISTORY ──────────────────────────────────────
  if (effectiveType === 'statetimeline') return buildStateTimelineOption(ctx);
  if (effectiveType === 'statushistory') return buildStatusHistoryOption(ctx);

  return null;
}
