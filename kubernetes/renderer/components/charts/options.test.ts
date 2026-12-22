import { describe, expect, it } from 'vitest';
import {
  buildDonutOption,
  buildGaugeOption,
  buildLineOption,
  buildStackedOption,
  DEFAULT_PALETTE,
  formatTime,
  spansDays
} from './options';
import type { ChartMarkLine, ChartSeries, ConcentricGaugeProps, DonutProps } from './types';

/** The parts of a built option these tests read back (builders return opaque `Record<string, unknown>`). */
interface LineSeriesOpt {
  name: string;
  type: string;
  smooth: boolean;
  showSymbol: boolean;
  connectNulls: boolean;
  stack?: string;
  itemStyle: { color: string };
  areaStyle?: { opacity?: number; color?: { type: string; colorStops: { color: string }[] } };
  data: Array<number | null>;
  markLine?: { data: Array<Record<string, unknown>> };
}
interface RingSeriesOpt {
  name: string;
  radius: string[];
  data: Array<{ name: string; value: number }>;
}
interface AxisOpt {
  splitNumber: number;
  data: unknown[];
  axisLabel: { formatter: (value: number) => string };
}
interface TooltipOpt {
  trigger: string;
  backgroundColor: string;
  borderColor: string;
  textStyle: { color: string };
  formatter: (items: unknown[]) => string;
}
interface LegendOpt {
  show: boolean;
  formatter: (name: string) => string;
}
interface GraphicOpt {
  left: string;
  top: string;
  style: { text: string };
}

describe('options builders', () => {
  describe('long ranges', () => {
    it('adds the day to the label once a chart reaches back a day or more', () => {
      const ts = new Date(2026, 10, 2, 14, 5, 9).getTime();
      expect(formatTime(ts, true)).toBe('11-02 14:05');
      const day = 24 * 60 * 60 * 1000;
      expect(spansDays([ts, ts + day - 1])).toBe(false);
      expect(spansDays([ts, ts + day])).toBe(true);
      expect(spansDays([ts])).toBe(false);
    });
  });

  describe('formatTime', () => {
    it('formats millisecond timestamp to HH:mm:ss', () => {
      const ts = new Date('2026-11-01T10:15:30Z').getTime();
      const formatted = formatTime(ts);
      expect(formatted).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    });

    it('returns String(ms) for invalid timestamps', () => {
      expect(formatTime(NaN)).toBe('NaN');
    });
  });

  describe('buildLineOption', () => {
    it('handles series count and order', () => {
      const times = [1000, 2000, 3000];
      const series: ChartSeries[] = [
        { name: 'cpu-a', values: [1, 2, 3], color: '--color-accent' },
        { name: 'cpu-b', values: [4, 5, 6], color: '--color-success' }
      ];
      const option = buildLineOption({ times, series });

      const seriesOpt = option.series as LineSeriesOpt[];
      expect(seriesOpt).toHaveLength(2);
      expect(seriesOpt[0].name).toBe('cpu-a');
      expect(seriesOpt[1].name).toBe('cpu-b');
      expect(seriesOpt[0].type).toBe('line');
      expect(seriesOpt[0].smooth).toBe(false);
      expect(seriesOpt[0].showSymbol).toBe(false);
      expect(seriesOpt[0].itemStyle.color).toBe('var(--color-accent)');
      expect(seriesOpt[1].itemStyle.color).toBe('var(--color-success)');
    });

    it('uses default palette in order when color is omitted', () => {
      const series: ChartSeries[] = [
        { name: 's1', values: [1, 2] },
        { name: 's2', values: [3, 4] },
        { name: 's3', values: [5, 6] },
        { name: 's4', values: [7, 8] },
        { name: 's5', values: [9, 10] },
        { name: 's6', values: [11, 12] }
      ];
      const option = buildLineOption({ times: [1000, 2000], series });
      const seriesOpt = option.series as LineSeriesOpt[];
      expect(seriesOpt[0].itemStyle.color).toBe(DEFAULT_PALETTE[0]);
      expect(seriesOpt[1].itemStyle.color).toBe(DEFAULT_PALETTE[1]);
      expect(seriesOpt[2].itemStyle.color).toBe(DEFAULT_PALETTE[2]);
      expect(seriesOpt[3].itemStyle.color).toBe(DEFAULT_PALETTE[3]);
      expect(seriesOpt[4].itemStyle.color).toBe(DEFAULT_PALETTE[4]);
      expect(seriesOpt[5].itemStyle.color).toBe(DEFAULT_PALETTE[0]); // wraps around
    });

    it('sets areaStyle gradient for non-stacked lines', () => {
      const option = buildLineOption({
        times: [1000, 2000],
        series: [{ name: 's1', values: [1, 2], color: '--color-accent' }]
      });
      const seriesOpt = (option.series as LineSeriesOpt[])[0];
      expect(seriesOpt.stack).toBeUndefined();
      expect(seriesOpt.areaStyle).toBeDefined();
      expect(seriesOpt.areaStyle?.color?.type).toBe('linear');
      expect(seriesOpt.areaStyle?.color?.colorStops[0].color).toContain('var(--color-accent)');
    });

    it('sets stack flag and opacity when stacked is true', () => {
      const option = buildLineOption({
        times: [1000, 2000],
        series: [{ name: 's1', values: [1, 2] }],
        stacked: true
      });
      const seriesOpt = (option.series as LineSeriesOpt[])[0];
      expect(seriesOpt.stack).toBe('total');
      expect(seriesOpt.areaStyle?.opacity).toBe(0.6);
    });

    it('preserves null gaps with connectNulls: false', () => {
      const values = [1, null, 3];
      const option = buildLineOption({
        times: [1000, 2000, 3000],
        series: [{ name: 's1', values }]
      });
      const seriesOpt = (option.series as LineSeriesOpt[])[0];
      expect(seriesOpt.connectNulls).toBe(false);
      expect(seriesOpt.data).toEqual([1, null, 3]);
    });

    it('configures yAxis with splitNumber 4 and precision formatting', () => {
      const option = buildLineOption({
        times: [1000, 2000],
        series: [{ name: 'cpu', values: [0.036, 0.2] }],
        unit: 'cores'
      });
      const yAxis = option.yAxis as AxisOpt;
      expect(yAxis.splitNumber).toBe(4);
      expect(typeof yAxis.axisLabel.formatter).toBe('function');
      expect(yAxis.axisLabel.formatter(0.07)).toBe('0.07 cores');
      expect(yAxis.axisLabel.formatter(1)).toBe('1 cores');
      expect(yAxis.axisLabel.formatter(0.0125)).toBe('0.0125 cores');
    });

    it('handles markLine values and attaches them to series[0]', () => {
      const markLines: ChartMarkLine[] = [
        { name: 'Limit', value: 2.5, color: '--color-error' },
        { name: 'Request', value: 1.0, color: '--color-warning' }
      ];
      const option = buildLineOption({
        times: [1000, 2000],
        series: [
          { name: 's1', values: [1, 2] },
          { name: 's2', values: [3, 4] }
        ],
        markLines
      });
      const seriesOpt = option.series as LineSeriesOpt[];
      expect(seriesOpt[0].markLine).toBeDefined();
      expect(seriesOpt[0].markLine?.data).toHaveLength(2);
      expect(seriesOpt[0].markLine?.data[0]).toMatchObject({
        name: 'Limit',
        yAxis: 2.5,
        value: 2.5,
        label: expect.objectContaining({ position: 'end', formatter: 'Limit' })
      });
      expect(seriesOpt[0].markLine?.data[1]).toMatchObject({
        name: 'Request',
        yAxis: 1.0,
        value: 1.0,
        label: expect.objectContaining({ position: 'end', formatter: 'Request' })
      });
      // Second series does not duplicate the markLine
      expect(seriesOpt[1].markLine).toBeUndefined();
    });

    it('formats tooltip with unit and precision', () => {
      const option = buildLineOption({
        times: [1000, 2000],
        series: [{ name: 'CPU', values: [1.2345, 2.6789] }],
        unit: 'cores',
        precision: 2
      });
      const tooltip = option.tooltip as TooltipOpt;
      expect(tooltip.trigger).toBe('axis');
      expect(tooltip.backgroundColor).toBe('var(--color-bg-elevated)');
      expect(tooltip.borderColor).toBe('var(--color-border)');
      expect(tooltip.textStyle.color).toBe('var(--color-text-primary)');

      const formatted = tooltip.formatter([
        { seriesName: 'CPU', value: 1.2345, color: 'var(--color-accent)', axisValue: '10:00:00' }
      ]);
      expect(formatted).toContain('10:00:00');
      expect(formatted).toContain('CPU');
      expect(formatted).toContain('1.23 cores');
    });

    it('formats tooltip with null/gap value', () => {
      const option = buildLineOption({
        times: [1000],
        series: [{ name: 'CPU', values: [null] }],
        unit: 'MiB'
      });
      const tooltip = option.tooltip as TooltipOpt;
      const formatted = tooltip.formatter([
        { seriesName: 'CPU', value: null, color: 'var(--color-accent)', axisValue: '10:00:00' }
      ]);
      expect(formatted).toContain('—');
    });

    it('handles yAxis unit formatter', () => {
      const option = buildLineOption({
        times: [1000],
        series: [{ name: 'mem', values: [10] }],
        unit: 'MiB'
      });
      const yAxis = option.yAxis as AxisOpt;
      expect(yAxis.axisLabel.formatter(10)).toBe('10 MiB');
    });

    it('handles empty cases', () => {
      const option = buildLineOption({
        times: [],
        series: []
      });
      expect(option.series as unknown[]).toHaveLength(0);
      expect((option.xAxis as AxisOpt).data).toEqual([]);
    });
  });

  describe('buildStackedOption', () => {
    it('caps series at 8 and marks them as stacked', () => {
      const series: ChartSeries[] = Array.from({ length: 12 }, (_, i) => ({
        name: `pod-${i}`,
        values: [i, i + 1]
      }));
      const option = buildStackedOption({
        times: [1000, 2000],
        series
      });

      const seriesOpt = option.series as LineSeriesOpt[];
      expect(seriesOpt).toHaveLength(8);
      expect(seriesOpt[0].name).toBe('pod-0');
      expect(seriesOpt[7].name).toBe('pod-7');
      seriesOpt.forEach(s => {
        expect(s.stack).toBe('total');
        expect(s.areaStyle?.opacity).toBe(0.6);
      });
    });

    it('handles empty series in stacked area', () => {
      const option = buildStackedOption({
        times: [],
        series: []
      });
      expect(option.series as unknown[]).toHaveLength(0);
    });
  });

  describe('buildGaugeOption', () => {
    it('sets innermost ring first with smaller radius than outer rings', () => {
      const props: ConcentricGaugeProps = {
        title: 'CPU',
        unit: 'cores',
        total: 100,
        rings: [
          { name: 'usage', value: 30, color: '--color-accent' },
          { name: 'requests', value: 60, color: '--color-warning' },
          { name: 'limits', value: 90, color: '--color-error' }
        ]
      };
      const option = buildGaugeOption(props);
      const series = option.series as RingSeriesOpt[];
      expect(series).toHaveLength(3);

      expect(series[0].name).toBe('usage');
      expect(series[1].name).toBe('requests');
      expect(series[2].name).toBe('limits');

      // Innermost first: parse inner radius percentages
      const r0Inner = parseFloat(series[0].radius[0]);
      const r1Inner = parseFloat(series[1].radius[0]);
      const r2Inner = parseFloat(series[2].radius[0]);

      expect(r0Inner).toBeLessThan(r1Inner);
      expect(r1Inner).toBeLessThan(r2Inner);
    });

    it('hides the legend when showLegend is false and shows it otherwise', () => {
      const base: ConcentricGaugeProps = {
        title: 'CPU',
        unit: 'cores',
        total: 100,
        rings: [{ name: 'usage', value: 30 }]
      };
      expect((buildGaugeOption(base).legend as LegendOpt).show).toBe(true);
      expect((buildGaugeOption({ ...base, showLegend: false }).legend as LegendOpt).show).toBe(
        false
      );
    });

    it('clamps ring visually when value exceeds total but displays real value in legend', () => {
      const props: ConcentricGaugeProps = {
        title: 'Memory',
        unit: 'GiB',
        total: 100,
        rings: [{ name: 'usage', value: 140, color: '--color-error' }]
      };
      const option = buildGaugeOption(props);
      const series = option.series as RingSeriesOpt[];

      // Visual slice is clamped to total (100)
      expect(series[0].data[0].value).toBe(100);
      expect(series[0].data[1].value).toBe(0);

      // Legend formatter outputs the real value (140 GiB)
      const legend = option.legend as LegendOpt;
      expect(legend.formatter('usage')).toBe('usage: 140 GiB');
    });

    it('sets centre text in title', () => {
      const props: ConcentricGaugeProps = {
        title: 'CPU',
        unit: '%',
        total: 100,
        rings: [{ name: 'usage', value: 45 }],
        centre: '45%'
      };
      const option = buildGaugeOption(props);
      const centre = option.graphic as GraphicOpt;
      expect(centre.left).toBe('center');
      expect(centre.top).toBe('middle');
      expect(centre.style.text).toBe('{v|45%}\n{t|CPU}');
    });

    it('handles empty rings case', () => {
      const props: ConcentricGaugeProps = {
        title: 'Empty',
        unit: '',
        total: 10,
        rings: []
      };
      const option = buildGaugeOption(props);
      expect(option.series as unknown[]).toEqual([]);
    });
  });

  describe('buildDonutOption', () => {
    it('omits zero slices', () => {
      const props: DonutProps = {
        slices: [
          { name: 'Running', value: 5, color: '--color-success' },
          { name: 'Pending', value: 0, color: '--color-warning' },
          { name: 'Failed', value: 1, color: '--color-error' }
        ]
      };
      const option = buildDonutOption(props);
      const series = (option.series as RingSeriesOpt[])[0];
      expect(series.data).toHaveLength(2);
      expect(series.data[0].name).toBe('Running');
      expect(series.data[0].value).toBe(5);
      expect(series.data[1].name).toBe('Failed');
      expect(series.data[1].value).toBe(1);
    });

    it('sets centre text if provided', () => {
      const props: DonutProps = {
        slices: [{ name: 'Running', value: 3 }],
        centre: '3 pods'
      };
      const option = buildDonutOption(props);
      const centre = option.graphic as GraphicOpt;
      expect(centre.style.text).toBe('{v|3 pods}');
    });

    it('sets showLegend correctly', () => {
      const optionDefault = buildDonutOption({
        slices: [{ name: 'Running', value: 3 }]
      });
      expect((optionDefault.legend as LegendOpt).show).toBe(true);

      const optionHidden = buildDonutOption({
        slices: [{ name: 'Running', value: 3 }],
        showLegend: false
      });
      expect((optionHidden.legend as LegendOpt).show).toBe(false);
    });

    it('handles empty slices and all-zero slices', () => {
      const optionEmpty = buildDonutOption({ slices: [] });
      expect(optionEmpty.series as unknown[]).toEqual([]);

      const optionAllZero = buildDonutOption({
        slices: [
          { name: 'a', value: 0 },
          { name: 'b', value: 0 }
        ]
      });
      expect(optionAllZero.series as unknown[]).toEqual([]);
    });
  });
});
