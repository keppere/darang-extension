import type {
  ChartMarkLine,
  ChartSeries,
  ConcentricGaugeProps,
  DonutProps,
  LineChartProps,
  StackedAreaChartProps
} from './types';

/** The fields of ECharts' tooltip callback parameter these builders read. */
interface TooltipParam {
  name?: string;
  seriesName?: string;
  value?: unknown;
  color?: string;
  percent?: number;
}

/** Canvas cannot resolve a CSS variable in a font stack, so the monospace face is spelled out. */
const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

export const DEFAULT_PALETTE = [
  'var(--color-accent)',
  'var(--color-success)',
  'var(--color-warning)',
  'var(--color-error)',
  'var(--color-ai)'
] as const;

export function toColorToken(color?: string, fallbackIndex = 0): string {
  if (!color) return DEFAULT_PALETTE[fallbackIndex % DEFAULT_PALETTE.length];
  return color.startsWith('var(') ? color : `var(${color})`;
}

/** `14:02:11`, or with the day in front (`11-02 14:02`) for a chart that reaches back a day or more, where the clock alone repeats. */
export function formatTime(ms: number, withDate = false): string {
  const d = new Date(ms);
  if (isNaN(d.getTime())) return String(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return withDate
    ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Whether the labels of a chart over `times` need the date. */
export function spansDays(times: readonly number[]): boolean {
  return times.length > 1 && times[times.length - 1] - times[0] >= DAY_MS;
}

export function buildLineOption(props: LineChartProps): Record<string, unknown> {
  const { times = [], series = [], markLines = [], unit, precision, stacked = false } = props;

  const withDate = spansDays(times);
  const timeLabels = times.map(t => formatTime(t, withDate));

  const markLineOpt =
    markLines.length > 0
      ? {
          silent: true,
          symbol: 'none',
          data: markLines.map((ml: ChartMarkLine) => {
            const color = toColorToken(ml.color);
            return {
              name: ml.name,
              yAxis: ml.value,
              value: ml.value,
              lineStyle: {
                type: 'dashed' as const,
                color
              },
              label: {
                show: true,
                position: 'end' as const,
                formatter: ml.name,
                color,
                fontSize: 10,
                fontFamily: MONO_FONT
              }
            };
          })
        }
      : undefined;

  const seriesOptions: Record<string, unknown>[] = series.map((s: ChartSeries, index: number) => {
    const color = toColorToken(s.color, index);
    const isFirst = index === 0;

    const areaStyle = stacked
      ? { opacity: 0.6 }
      : {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: `color-mix(in srgb, ${color} 25%, transparent)` },
              { offset: 1, color: `color-mix(in srgb, ${color} 0%, transparent)` }
            ]
          }
        };

    return {
      name: s.name,
      type: 'line' as const,
      smooth: false,
      showSymbol: false,
      connectNulls: false,
      stack: stacked ? 'total' : undefined,
      itemStyle: { color },
      lineStyle: { width: 1.5, color },
      areaStyle,
      data: s.values,
      ...(isFirst && markLineOpt ? { markLine: markLineOpt } : {})
    };
  });

  if (seriesOptions.length === 0 && markLineOpt) {
    seriesOptions.push({
      type: 'line' as const,
      name: '',
      data: [],
      markLine: markLineOpt
    });
  }

  return {
    backgroundColor: 'transparent',
    grid: {
      top: 24,
      left: 48,
      right: 16,
      bottom: 24,
      containLabel: true
    },
    legend: {
      show: series.length > 1,
      top: 0,
      right: 0,
      icon: 'rect',
      itemWidth: 10,
      itemHeight: 6,
      textStyle: {
        color: 'var(--color-text-muted)',
        fontSize: 10,
        fontFamily: MONO_FONT
      }
    },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'var(--color-bg-elevated)',
      borderColor: 'var(--color-border)',
      borderWidth: 1,
      textStyle: {
        color: 'var(--color-text-primary)',
        fontSize: 11,
        fontFamily: MONO_FONT
      },
      formatter: (params: unknown) => {
        const items = Array.isArray(params) ? params : params ? [params] : [];
        if (items.length === 0) return '';
        const axisVal = (items[0] as { axisValue?: string })?.axisValue ?? '';
        let res = `<div style="font-size:10px;font-family:var(--font-mono);margin-bottom:4px;color:var(--color-text-muted)">${axisVal}</div>`;
        items.forEach((p: TooltipParam) => {
          if (!p || p.seriesName === undefined) return;
          const valNum = typeof p.value === 'number' ? p.value : parseFloat(String(p.value));
          const formatted = isNaN(valNum)
            ? (p.value ?? '—')
            : precision !== undefined
              ? valNum.toFixed(precision)
              : valNum.toString();
          const unitSuffix = unit ? ` ${unit}` : '';
          res += `<div style="display:flex;align-items:center;gap:6px;font-size:11px;font-family:var(--font-mono);margin-top:2px">
            <span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${p.color}"></span>
            <span>${p.seriesName}: <b style="color:var(--color-text-primary)">${formatted}${unitSuffix}</b></span>
          </div>`;
        });
        return res;
      }
    },
    xAxis: {
      type: 'category',
      data: timeLabels,
      boundaryGap: false,
      axisLine: { lineStyle: { color: 'var(--color-border)' } },
      axisLabel: {
        color: 'var(--color-text-muted)',
        fontSize: 10,
        fontFamily: MONO_FONT
      },
      axisTick: { show: false }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      axisLine: { show: false },
      splitLine: {
        lineStyle: {
          color: 'var(--color-border)',
          type: 'dashed'
        }
      },
      axisLabel: {
        color: 'var(--color-text-muted)',
        fontSize: 10,
        fontFamily: MONO_FONT,
        formatter: (v: number) => {
          const numStr = Number.isInteger(v) ? String(v) : parseFloat(v.toPrecision(3)).toString();
          return unit ? `${numStr} ${unit}` : numStr;
        }
      }
    },
    series: seriesOptions
  };
}

export function buildStackedOption(
  props: StackedAreaChartProps | LineChartProps
): Record<string, unknown> {
  const series = props.series || [];
  // Stacked area: at most 8 series are drawn, anything beyond is the caller's job (it passes an "others" series)
  const cappedSeries = series.slice(0, 8);
  return buildLineOption({
    ...props,
    series: cappedSeries,
    stacked: true
  });
}

/**
 * Text in the middle of a ring chart: a big line and an optional small one under it. It is a `graphic` element, not a `title`:
 * a title with `left: 'center'` and `textAlign: 'center'` is shifted left by half its width, so it never sits in the hole.
 */
function centreText(text: string, subtext?: string): Record<string, unknown> {
  return {
    type: 'text',
    left: 'center',
    top: 'middle',
    silent: true,
    style: {
      text: subtext ? `{v|${text}}\n{t|${subtext}}` : `{v|${text}}`,
      rich: {
        v: {
          fontSize: 16,
          fontWeight: 'bold',
          fontFamily: MONO_FONT,
          fill: 'var(--color-text-primary)',
          align: 'center',
          lineHeight: 20
        },
        t: {
          fontSize: 10,
          fontFamily: MONO_FONT,
          fill: 'var(--color-text-muted)',
          align: 'center',
          lineHeight: 14
        }
      }
    }
  };
}

export function buildGaugeOption(props: ConcentricGaugeProps): Record<string, unknown> {
  const { title, unit, total, rings = [], centre } = props;

  if (rings.length === 0) {
    return { series: [] };
  }

  const n = rings.length;
  const baseInner = 45;
  const baseOuter = 85;
  const gap = n > 1 ? 4 : 0;
  const thickness = n === 1 ? 14 : (baseOuter - baseInner - (n - 1) * gap) / n;

  const maxVal = total > 0 ? total : 0;

  // Innermost first: rings[0] is usage, smallest radius. Outer rings are bigger totals.
  const series = rings.map((ring, i) => {
    const rInner = n === 1 ? 68 : baseInner + i * (thickness + gap);
    const rOuter = n === 1 ? 82 : rInner + thickness;

    const clampedValue = Math.max(0, Math.min(ring.value, maxVal));
    const remainder = Math.max(0, maxVal - clampedValue);
    const color = toColorToken(ring.color, i);

    return {
      name: ring.name,
      type: 'pie' as const,
      radius: [`${rInner.toFixed(1)}%`, `${rOuter.toFixed(1)}%`],
      center: ['50%', '50%'],
      startAngle: 90,
      clockwise: true,
      avoidLabelOverlap: false,
      label: { show: false },
      silent: false,
      data: [
        {
          name: ring.name,
          value: clampedValue,
          itemStyle: {
            color,
            borderRadius: 8
          }
        },
        {
          name: '',
          value: remainder === 0 && clampedValue === 0 ? 1 : remainder,
          itemStyle: {
            color: 'var(--color-border-subtle)'
          },
          silent: true,
          label: { show: false },
          labelLine: { show: false }
        }
      ]
    };
  });

  return {
    backgroundColor: 'transparent',
    graphic:
      centre || title
        ? centreText(centre ?? title, centre && title ? title : undefined)
        : undefined,
    tooltip: {
      show: true,
      backgroundColor: 'var(--color-bg-elevated)',
      borderColor: 'var(--color-border)',
      borderWidth: 1,
      textStyle: {
        color: 'var(--color-text-primary)',
        fontSize: 11,
        fontFamily: MONO_FONT
      },
      formatter: (params: TooltipParam) => {
        if (!params || !params.name) return '';
        const ring = rings.find(r => r.name === params.name);
        const val = ring ? ring.value : params.value;
        const unitSuffix = unit ? ` ${unit}` : '';
        return `<div style="font-family:var(--font-mono);font-size:11px">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${params.color};margin-right:6px"></span>
          <span>${params.name}: <b style="color:var(--color-text-primary)">${val}${unitSuffix}</b></span>
        </div>`;
      }
    },
    legend: {
      show: props.showLegend !== false,
      bottom: 0,
      left: 'center',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      textStyle: {
        color: 'var(--color-text-primary)',
        fontSize: 11,
        fontFamily: MONO_FONT
      },
      formatter: (name: string) => {
        const ring = rings.find(r => r.name === name);
        if (!ring) return name;
        const unitSuffix = unit ? ` ${unit}` : '';
        return `${ring.name}: ${ring.value}${unitSuffix}`;
      }
    },
    series
  };
}

export function buildDonutOption(props: DonutProps): Record<string, unknown> {
  const slices = (props.slices || []).filter(s => s.value > 0);
  if (slices.length === 0) {
    return { series: [] };
  }

  const seriesData = slices.map((s, index) => ({
    name: s.name,
    value: s.value,
    itemStyle: {
      color: toColorToken(s.color, index)
    }
  }));

  return {
    backgroundColor: 'transparent',
    graphic: props.centre ? centreText(props.centre) : undefined,
    tooltip: {
      trigger: 'item',
      backgroundColor: 'var(--color-bg-elevated)',
      borderColor: 'var(--color-border)',
      borderWidth: 1,
      textStyle: {
        color: 'var(--color-text-primary)',
        fontSize: 11,
        fontFamily: MONO_FONT
      },
      formatter: (params: TooltipParam) => {
        return `<div style="font-family:var(--font-mono);font-size:11px">
          <span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${params.color};margin-right:6px"></span>
          <span>${params.name}: <b style="color:var(--color-text-primary)">${params.value} (${params.percent}%)</b></span>
        </div>`;
      }
    },
    legend: {
      show: props.showLegend !== false,
      bottom: 0,
      left: 'center',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      textStyle: {
        color: 'var(--color-text-primary)',
        fontSize: 11,
        fontFamily: MONO_FONT
      }
    },
    series: [
      {
        type: 'pie' as const,
        radius: ['55%', '75%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: true,
        itemStyle: {
          borderRadius: 4,
          borderColor: 'var(--color-bg-app)',
          borderWidth: 2
        },
        label: { show: false },
        emphasis: {
          label: {
            show: false
          }
        },
        data: seriesData
      }
    ]
  };
}
