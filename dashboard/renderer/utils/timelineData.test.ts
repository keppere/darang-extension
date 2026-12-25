import { describe, expect, it } from 'vitest';
import {
  MAX_LEGEND_VALUES,
  buildTimelineData,
  contrastText,
  escapeHtml,
  timelineColumns
} from './timelineData';
import type { TimelineInput } from './timelineData';

const base = (over: Partial<TimelineInput>): TimelineInput => ({
  rows: [],
  fieldNames: [],
  formatValue: raw => String(raw),
  paletteColor: (_text, i) => `p${i}`,
  formatPosition: raw => String(raw),
  ...over
});

describe('timelineColumns', () => {
  it('uses the picked state columns, one lane each', () => {
    expect(
      timelineColumns({ fieldNames: ['t', 'a', 'b'], xAxisColumn: 't', yAxisColumns: ['a', 'b'] })
    ).toEqual({ xCol: 't', groupCol: null, valueCols: ['a', 'b'] });
  });

  it('falls back to the value column, then the first other column', () => {
    expect(timelineColumns({ fieldNames: ['t', 'a', 'b'], valueColumn: 'b' }).valueCols).toEqual([
      'b'
    ]);
    expect(timelineColumns({ fieldNames: ['t', 'a'] }).valueCols).toEqual(['a']);
  });

  it('reads long data through a row name column', () => {
    expect(
      timelineColumns({
        fieldNames: ['t', 'host', 'state'],
        xAxisColumn: 't',
        yAxisColumns: ['host', 'state'],
        options: { timelineGroupColumn: 'host' }
      })
    ).toEqual({ xCol: 't', groupCol: 'host', valueCols: ['state'] });
  });
});

describe('buildTimelineData: state timeline', () => {
  const rows = [
    { t: '2026-01-01T00:00:00Z', api: 'up', db: 'up' },
    { t: '2026-01-01T00:01:00Z', api: 'up', db: 'down' },
    { t: '2026-01-01T00:02:00Z', api: 'down', db: 'up' },
    { t: '2026-01-01T00:03:00Z', api: 'up', db: null }
  ];
  const t0 = Date.parse('2026-01-01T00:00:00Z');
  const min = 60_000;

  it('joins equal neighbours into one region that runs to the next value', () => {
    const data = buildTimelineData(
      base({ rows, fieldNames: ['t', 'api', 'db'], xAxisColumn: 't', yAxisColumns: ['api', 'db'] }),
      'state'
    );
    expect(data.axis).toBe('time');
    expect(data.lanes).toEqual(['api', 'db']);
    const api = data.cells.filter(c => c.lane === 0).map(c => [c.text, c.start - t0, c.end - t0]);
    expect(api).toEqual([
      ['up', 0, 2 * min],
      ['down', 2 * min, 3 * min],
      ['up', 3 * min, 4 * min]
    ]);
    // A null with no mapping is a gap, not a state.
    expect(data.cells.filter(c => c.lane === 1).map(c => c.text)).toEqual(['up', 'down', 'up']);
  });

  it('keeps every value apart when merging is off', () => {
    const data = buildTimelineData(
      base({
        rows,
        fieldNames: ['t', 'api'],
        xAxisColumn: 't',
        yAxisColumns: ['api'],
        options: { timelineMergeValues: false }
      }),
      'state'
    );
    expect(data.cells.map(c => c.text)).toEqual(['up', 'up', 'down', 'up']);
  });

  it('gives each distinct value a palette color, unless a mapping or threshold colors it', () => {
    const data = buildTimelineData(
      base({
        rows,
        fieldNames: ['t', 'api', 'db'],
        xAxisColumn: 't',
        yAxisColumns: ['api', 'db'],
        fieldConfig: {
          mappings: [
            { type: 'value', value: 'down', text: 'DOWN', color: 'red' },
            { type: 'special', match: 'null', text: 'No data', color: 'gray' }
          ]
        }
      }),
      'state'
    );
    expect(data.legend).toEqual([
      { text: 'up', color: 'p0' },
      { text: 'DOWN', color: 'red' },
      { text: 'No data', color: 'gray' }
    ]);
  });

  it('colors numbers by threshold step when asked', () => {
    const data = buildTimelineData(
      base({
        rows: [
          { t: 1, v: 10 },
          { t: 2, v: 90 }
        ],
        fieldNames: ['t', 'v'],
        options: { timelineColorMode: 'thresholds' },
        fieldConfig: {
          thresholds: {
            mode: 'absolute',
            steps: [
              { value: null, color: 'green' },
              { value: 80, color: 'red' }
            ]
          }
        }
      }),
      'state'
    );
    expect(data.axis).toBe('value');
    expect(data.cells.map(c => c.color)).toEqual(['green', 'red']);
  });

  it('places text times on a category axis in order of appearance', () => {
    const data = buildTimelineData(
      base({
        rows: [
          { step: 'build', s: 'ok' },
          { step: 'test', s: 'fail' }
        ],
        fieldNames: ['step', 's']
      }),
      'state'
    );
    expect(data.axis).toBe('category');
    expect(data.positionLabels).toEqual(['build', 'test']);
    expect(data.cells.map(c => [c.start, c.end])).toEqual([
      [0, 1],
      [1, 2]
    ]);
  });
});

describe('buildTimelineData: status history', () => {
  it('lays long data out as one row per name and one column per time', () => {
    const data = buildTimelineData(
      base({
        rows: [
          { t: 1, host: 'a', s: 'ok' },
          { t: 1, host: 'b', s: 'ok' },
          { t: 2, host: 'a', s: 'ok' },
          { t: 2, host: 'b', s: 'bad' }
        ],
        fieldNames: ['t', 'host', 's'],
        xAxisColumn: 't',
        options: { timelineGroupColumn: 'host' }
      }),
      'status'
    );
    expect(data.lanes).toEqual(['a', 'b']);
    expect(data.positionLabels).toEqual(['1', '2']);
    // No merging in a status history: one cell per value.
    expect(data.cells.map(c => [c.lane, c.column, c.text])).toEqual([
      [0, 0, 'ok'],
      [0, 1, 'ok'],
      [1, 0, 'ok'],
      [1, 1, 'bad']
    ]);
  });
});

describe('contrastText', () => {
  it('picks dark text on light fills and light text on dark ones', () => {
    expect(contrastText('#ffffff')).toBe('#111111');
    expect(contrastText('rgb(10, 20, 30)')).toBe('#ffffff');
    expect(contrastText(undefined)).toBe('#ffffff');
  });
});

describe('buildTimelineData: legend', () => {
  const lane = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ t: i, state: `s${i}` }));

  it('lists each value once while there are few of them', () => {
    const data = buildTimelineData(
      base({
        rows: [...lane(3), { t: 3, state: 's0' }],
        fieldNames: ['t', 'state'],
        xAxisColumn: 't'
      }),
      'state'
    );
    expect(data.legend.map(l => l.text)).toEqual(['s0', 's1', 's2']);
  });

  it('drops the legend when there are more values than it can show', () => {
    const atCap = buildTimelineData(
      base({ rows: lane(MAX_LEGEND_VALUES), fieldNames: ['t', 'state'], xAxisColumn: 't' }),
      'state'
    );
    expect(atCap.legend).toHaveLength(MAX_LEGEND_VALUES);
    const over = buildTimelineData(
      base({ rows: lane(MAX_LEGEND_VALUES + 1), fieldNames: ['t', 'state'], xAxisColumn: 't' }),
      'state'
    );
    expect(over.legend).toEqual([]);
    expect(over.cells).toHaveLength(MAX_LEGEND_VALUES + 1);
  });
});

describe('escapeHtml', () => {
  it('turns markup into text', () => {
    expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'
    );
    expect(escapeHtml("Tom & Jerry's")).toBe('Tom &amp; Jerry&#39;s');
  });
});
