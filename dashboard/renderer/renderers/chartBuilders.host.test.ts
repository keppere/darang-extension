import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

import type * as echarts from 'echarts';
import type { ChartBuilderContext } from './types';
import { buildBarChartOption } from './barChartBuilder';
import { buildLineChartOption } from './lineChartBuilder';
import { buildPieChartOption } from './pieChartBuilder';
import { buildAdvancedChartOption, candleColumn } from './advancedChartBuilder';
import { buildStateTimelineOption, buildStatusHistoryOption } from './timelineChartBuilder';

function context(over: Partial<ChartBuilderContext>): ChartBuilderContext {
  return {
    title: 'Test',
    effectiveType: 'line',
    rows: [],
    fields: [],
    chartColors: ['#111111', '#222222'],
    getSeriesColor: (_key, i) => (i % 2 === 0 ? '#111111' : '#222222'),
    baseOption: { tooltip: { trigger: 'axis' }, legend: { show: true } },
    ...over
  };
}

type Series = {
  data?: unknown[];
  markLine?: { data?: unknown[] };
  markArea?: { data?: unknown[] };
};
const seriesOf = (option: echarts.EChartsOption | null) => (option?.series ?? []) as Series[];
const axisOf = (option: echarts.EChartsOption | null, key: 'xAxis' | 'yAxis') =>
  option?.[key] as { min?: number; max?: number };

const twoSeries = [
  { x: 'a', p: 30, q: 40 },
  { x: 'b', p: 20, q: 50 }
];
const twoFields = [{ name: 'x' }, { name: 'p' }, { name: 'q' }];

describe('thresholds on axis charts', () => {
  it('measures percentage steps against the stacked totals on a stacked chart', () => {
    const option = buildBarChartOption(
      context({
        effectiveType: 'stackedcolumn',
        rows: twoSeries,
        fields: twoFields,
        xAxisColumn: 'x',
        yAxisColumns: ['p', 'q'],
        options: { thresholdsStyle: 'line' },
        fieldConfig: {
          thresholds: {
            mode: 'percentage',
            steps: [
              { value: null, color: 'green' },
              { value: 50, color: 'red' }
            ]
          }
        }
      })
    );
    // Stacks reach 70 at most, so 50 % of the range 0 to 70 is 35, not 50 % of the biggest single value (25).
    const line = seriesOf(option)[0].markLine?.data?.[0] as { yAxis?: number };
    expect(line.yAxis).toBe(35);
  });

  it('extends the value axis so a step above the data is drawn', () => {
    const option = buildLineChartOption(
      context({
        rows: twoSeries,
        fields: twoFields,
        xAxisColumn: 'x',
        yAxisColumns: ['p'],
        options: { thresholdsStyle: 'line' },
        fieldConfig: {
          thresholds: {
            mode: 'absolute',
            steps: [
              { value: null, color: 'green' },
              { value: 100, color: 'red' }
            ]
          }
        }
      })
    );
    expect(axisOf(option, 'yAxis').max).toBeGreaterThanOrEqual(100);
  });

  it('fills the regions from zero up to a step above the data', () => {
    const option = buildLineChartOption(
      context({
        rows: [
          { x: 'a', p: 5 },
          { x: 'b', p: 9 }
        ],
        fields: [{ name: 'x' }, { name: 'p' }],
        xAxisColumn: 'x',
        yAxisColumns: ['p'],
        options: { thresholdsStyle: 'area' },
        fieldConfig: {
          thresholds: {
            mode: 'absolute',
            steps: [
              { value: null, color: 'green' },
              { value: 80, color: 'red' }
            ]
          }
        }
      })
    );
    const { max } = axisOf(option, 'yAxis');
    const regions = seriesOf(option)[0].markArea?.data as { yAxis: number }[][];
    expect(regions.map(r => r.map(end => end.yAxis))).toEqual([
      [0, 80],
      [80, max]
    ]);
  });

  it('leaves the value axis alone when the user set a maximum or the steps are hidden', () => {
    const thresholds = {
      mode: 'absolute' as const,
      steps: [
        { value: null, color: 'green' },
        { value: 100, color: 'red' }
      ]
    };
    const base = { rows: twoSeries, fields: twoFields, xAxisColumn: 'x', yAxisColumns: ['p'] };
    const userMax = buildLineChartOption(
      context({
        ...base,
        options: { thresholdsStyle: 'line', max: 60 },
        fieldConfig: { thresholds }
      })
    );
    expect(axisOf(userMax, 'yAxis').max).toBe(60);
    const hidden = buildLineChartOption(context({ ...base, fieldConfig: { thresholds } }));
    expect(axisOf(hidden, 'yAxis').max).toBeUndefined();
  });
});

describe('empty cells', () => {
  it('draws no bar for an empty cell, also in a 100 % stack', () => {
    const rows = [
      { x: 'a', p: 30, q: null },
      { x: 'b', p: '', q: 50 }
    ];
    const plain = buildBarChartOption(
      context({
        effectiveType: 'column',
        rows,
        fields: twoFields,
        xAxisColumn: 'x',
        yAxisColumns: ['p', 'q']
      })
    );
    expect(seriesOf(plain).map(s => s.data)).toEqual([
      [30, null],
      [null, 50]
    ]);
    const full = buildBarChartOption(
      context({
        effectiveType: 'stackedcolumn100',
        rows,
        fields: twoFields,
        xAxisColumn: 'x',
        yAxisColumns: ['p', 'q']
      })
    );
    expect(seriesOf(full).map(s => s.data)).toEqual([
      [100, null],
      [null, 100]
    ]);
  });
});

describe('histogram', () => {
  it('counts no empty cell, and takes more rows than a function call has room for', () => {
    const rows = Array.from({ length: 150_000 }, (_, i) => ({ v: 5 + (i % 2) * 2 }));
    const option = buildBarChartOption(
      context({
        effectiveType: 'histogram',
        rows: [...rows, { v: null }, { v: '' }],
        fields: [{ name: 'v' }],
        valueColumn: 'v',
        options: { histogramBins: 2 }
      })
    );
    expect(seriesOf(option)[0].data).toEqual([75_000, 75_000]);
  });
});

describe('candlestick columns', () => {
  it('takes no opening or closing time for a price', () => {
    const names = ['symbol', 'open_time', 'close_time', 'open_price', 'close_price'];
    expect(candleColumn(names, undefined, ['open', 'o'], 1, 'symbol')).toBe('open_price');
    expect(candleColumn(names, undefined, ['close', 'c'], 2, 'symbol')).toBe('close_price');
  });

  it('prefers an exact name and never takes the x column', () => {
    const names = ['open_time', 'open', 'high', 'low', 'close'];
    expect(candleColumn(names, undefined, ['open', 'o'], 1, 'open_time')).toBe('open');
    expect(
      candleColumn(['open_time', 'open_price', 'close'], undefined, ['open', 'o'], 1, 'open_time')
    ).toBe('open_price');
  });

  it('reads the prices from the named columns when time comes first', () => {
    const option = buildAdvancedChartOption(
      context({
        effectiveType: 'candlestick',
        rows: [{ open_time: '2026-01-01', open: 1, high: 4, low: 0, close: 3 }],
        fields: ['open_time', 'open', 'high', 'low', 'close'].map(name => ({ name })),
        xAxisColumn: 'open_time'
      })
    );
    const candles = seriesOf(option).find(s => Array.isArray(s.data?.[0]));
    expect(candles?.data?.[0]).toEqual([1, 3, 0, 4]);
  });
});

describe('timeline tooltips', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const rows = [
    { t: 'a', [evil]: evil },
    { t: 'b', [evil]: 'ok' }
  ];
  const ctx = context({
    rows,
    fields: [{ name: 't' }, { name: evil }],
    xAxisColumn: 't',
    yAxisColumns: [evil]
  });
  const tooltipText = (option: echarts.EChartsOption | null) => {
    const formatter = (option?.tooltip as { formatter: (p: unknown) => string }).formatter;
    return formatter({ value: [0, 0, 1, 0], marker: '' });
  };

  it('shows query text in a state timeline tooltip as text, not markup', () => {
    const text = tooltipText(buildStateTimelineOption({ ...ctx, effectiveType: 'statetimeline' }));
    expect(text).not.toContain('<img');
    expect(text).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('shows query text in a status history tooltip as text, not markup', () => {
    const text = tooltipText(buildStatusHistoryOption({ ...ctx, effectiveType: 'statushistory' }));
    expect(text).not.toContain('<img');
    expect(text).toContain('&lt;img');
  });

  it('leaves the legend out when values are colored by threshold steps', () => {
    const option = buildStateTimelineOption({
      ...ctx,
      effectiveType: 'statetimeline',
      options: { timelineColorMode: 'thresholds' }
    });
    expect(seriesOf(option)).toHaveLength(1);
  });
});

describe('values of a real database', () => {
  it('places a PostgreSQL timestamp on the time axis', () => {
    const rows = [
      { at: '2026-12-30 01:23:13.294781+00', v: 1 },
      { at: '2026-12-30 01:24:13+00', v: 2 }
    ];
    const option = buildLineChartOption(
      context({ effectiveType: 'timeseries', rows, fields: [{ name: 'at' }, { name: 'v' }] })
    );
    expect(option.xAxis).toMatchObject({ type: 'time' });
    expect(seriesOf(option)[0].data).toEqual([
      [Date.UTC(2026, 11, 30, 1, 23, 13, 294), 1],
      [Date.UTC(2026, 11, 30, 1, 24, 13), 2]
    ]);
  });

  it('draws a time series whose column holds no times by its categories', () => {
    const rows = [{ at: 'north', v: 1 }];
    const option = buildLineChartOption(
      context({ effectiveType: 'timeseries', rows, fields: [{ name: 'at' }, { name: 'v' }] })
    );
    expect(option.xAxis).toMatchObject({ type: 'category', data: ['north'] });
    expect(seriesOf(option)[0].data).toEqual([1]);
  });

  it('leaves out of a pie what is no share, and says so', () => {
    const rows = [
      { k: 'a', v: '10.5' },
      { k: 'b', v: null },
      { k: 'c', v: -4 },
      { k: 'd', v: 'text' }
    ];
    const option = buildPieChartOption(
      context({ effectiveType: 'pie', rows, fields: [{ name: 'k' }, { name: 'v' }] })
    );
    expect(seriesOf(option)[0].data).toMatchObject([{ name: 'a', value: 10.5 }]);
    expect(option.title).toMatchObject({ text: expect.stringContaining('3 not shown') });
  });

  it('cuts a long category on the axis of a bar chart', () => {
    const rows = [{ k: 'x'.repeat(130), v: 1 }];
    const option = buildBarChartOption(
      context({ effectiveType: 'bar', rows, fields: [{ name: 'k' }, { name: 'v' }] })
    );
    const axis = option?.yAxis as { axisLabel: { formatter: (label: string) => string } };
    expect(axis.axisLabel.formatter('x'.repeat(130))).toHaveLength(24);
  });

  it('draws one bar for a histogram of one value', () => {
    const option = buildBarChartOption(
      context({ effectiveType: 'histogram', rows: [{ v: 42.5 }], fields: [{ name: 'v' }] })
    );
    expect(option?.xAxis).toMatchObject({ data: ['42.5'] });
    expect(seriesOf(option)[0].data).toEqual([1]);
  });

  it('names no series after the widget in the legend', () => {
    const rows = [
      { at: '2026-12-30 01:23:13+00', state: 'up' },
      { at: '2026-12-30 01:24:13+00', state: 'down' }
    ];
    const option = buildStateTimelineOption(
      context({ effectiveType: 'statetimeline', rows, fields: [{ name: 'at' }, { name: 'state' }] })
    );
    expect(option?.legend).toMatchObject({ data: ['up', 'down'] });
    const heatmap = buildAdvancedChartOption(
      context({
        effectiveType: 'heatmap',
        rows: [{ a: 'x', b: 'y', n: 1 }],
        fields: [{ name: 'a' }, { name: 'b' }, { name: 'n' }]
      })
    );
    expect(heatmap?.legend).toEqual({ show: false });
  });
});

describe('horizontal bars', () => {
  const horizontal = ['bar', 'stackedbar', 'stackedbar100'] as const;
  const upright = ['column', 'stackedcolumn', 'stackedcolumn100'] as const;
  const build = (effectiveType: ChartBuilderContext['effectiveType'], over = {}) =>
    buildBarChartOption(
      context({
        effectiveType,
        rows: twoSeries,
        fields: twoFields,
        xAxisColumn: 'x',
        yAxisColumns: ['p', 'q'],
        ...over
      })
    );

  it.each(horizontal)('%s lists the rows from the top, as the query sorts them', type => {
    expect(build(type)?.yAxis).toMatchObject({ type: 'category', data: ['a', 'b'], inverse: true });
    expect(build(type)?.xAxis).toMatchObject({ type: 'value', inverse: false });
  });

  it.each(upright)('%s keeps the rows from left to right and its values upward', type => {
    expect((build(type)?.xAxis as { inverse?: boolean }).inverse).toBeFalsy();
    expect(build(type)?.yAxis).toMatchObject({ type: 'value', inverse: false });
  });

  it('writes chosen decimals with the thousands separator', () => {
    const option = build('bar', { fieldConfig: { decimals: 2 } });
    const axis = option?.xAxis as { axisLabel: { formatter: (v: number) => string } };
    expect(axis.axisLabel.formatter(6000)).toBe(
      (6000).toLocaleString(undefined, { minimumFractionDigits: 2 })
    );
  });
});
