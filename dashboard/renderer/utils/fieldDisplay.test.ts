import { describe, expect, it } from 'vitest';
import type { ThresholdConfig, ValueMapping } from '@shared/types/query.types';
import {
  applyValueMappings,
  columnNumbers,
  reduceValues,
  sortedThresholdSteps,
  thresholdColorFor,
  thresholdMarks,
  toNumberOrNull,
  valueExtent
} from './fieldDisplay';

describe('toNumberOrNull', () => {
  it('keeps numbers and numeric text, and turns empty or non-numeric cells into a gap', () => {
    expect(toNumberOrNull(3)).toBe(3);
    expect(toNumberOrNull('12.5')).toBe(12.5);
    expect(toNumberOrNull(0)).toBe(0);
    expect(toNumberOrNull(null)).toBeNull();
    expect(toNumberOrNull(undefined)).toBeNull();
    expect(toNumberOrNull('')).toBeNull();
    expect(toNumberOrNull('n/a')).toBeNull();
    expect(toNumberOrNull(Number.NaN)).toBeNull();
    expect(toNumberOrNull(true)).toBe(1);
  });
});

describe('reduceValues', () => {
  const values = [4, 1, 7, 2];

  it.each([
    ['last', 2],
    ['first', 4],
    ['min', 1],
    ['max', 7],
    ['sum', 14],
    ['mean', 3.5],
    ['count', 4]
  ] as const)('%s', (calc, expected) => {
    expect(reduceValues(values, calc)).toBe(expected);
  });

  it('has nothing to reduce in an empty column, apart from its count', () => {
    expect(reduceValues([], 'last')).toBeNull();
    expect(reduceValues([], 'count')).toBe(0);
  });

  it('reads a column skipping empty cells', () => {
    expect(columnNumbers([{ v: 1 }, { v: null }, { v: '3' }, { v: 'x' }], 'v')).toEqual([1, 3]);
  });
});

describe('applyValueMappings', () => {
  const mappings: ValueMapping[] = [
    { type: 'value', value: '0', text: 'Down', color: 'red' },
    { type: 'range', from: 1, to: 50, text: 'Low' },
    { type: 'range', from: 51, color: 'green' },
    { type: 'regex', pattern: '^err', text: 'Error' },
    { type: 'special', match: 'null', text: 'No data', color: 'gray' },
    { type: 'regex', pattern: '([', text: 'never' }
  ];

  it('returns the first mapping that matches', () => {
    expect(applyValueMappings(0, mappings)).toEqual({ text: 'Down', color: 'red' });
    expect(applyValueMappings('0', mappings)).toEqual({ text: 'Down', color: 'red' });
    expect(applyValueMappings(20, mappings)).toEqual({ text: 'Low' });
    expect(applyValueMappings(99, mappings)).toEqual({ color: 'green' });
    expect(applyValueMappings('error: disk', mappings)).toEqual({ text: 'Error' });
    expect(applyValueMappings(null, mappings)).toEqual({ text: 'No data', color: 'gray' });
  });

  it('returns null when nothing matches, and ignores a pattern that does not compile', () => {
    expect(applyValueMappings('ok', mappings)).toBeNull();
    expect(applyValueMappings('([', [{ type: 'regex', pattern: '([', text: 'x' }])).toBeNull();
    expect(applyValueMappings(5, undefined)).toBeNull();
  });

  it('matches the special values', () => {
    const special = (match: ValueMapping['match']): ValueMapping[] => [
      { type: 'special', match, text: 'hit' }
    ];
    expect(applyValueMappings('', special('empty'))?.text).toBe('hit');
    expect(applyValueMappings(Number.NaN, special('nan'))?.text).toBe('hit');
    expect(applyValueMappings(true, special('true'))?.text).toBe('hit');
    expect(applyValueMappings('false', special('false'))?.text).toBe('hit');
    expect(applyValueMappings('x', special('null'))).toBeNull();
  });
});

describe('thresholds', () => {
  const thresholds: ThresholdConfig = {
    mode: 'absolute',
    steps: [
      { value: 80, color: 'red' },
      { value: null, color: 'green' },
      { value: 50, color: 'orange' }
    ]
  };

  it('sorts the steps, base first', () => {
    expect(sortedThresholdSteps(thresholds.steps).map(s => s.value)).toEqual([null, 50, 80]);
  });

  it('colors a value by the highest step it reaches', () => {
    expect(thresholdColorFor(10, thresholds)).toBe('green');
    expect(thresholdColorFor(50, thresholds)).toBe('orange');
    expect(thresholdColorFor(95, thresholds)).toBe('red');
    expect(thresholdColorFor(1, { mode: 'absolute', steps: [] })).toBeUndefined();
  });

  it('places percentage steps between min and max', () => {
    const pct: ThresholdConfig = {
      mode: 'percentage',
      steps: [
        { value: null, color: 'green' },
        { value: 50, color: 'red' }
      ]
    };
    expect(thresholdColorFor(140, pct, 100, 200)).toBe('green');
    expect(thresholdColorFor(150, pct, 100, 200)).toBe('red');
  });

  it('draws nothing when the style is off', () => {
    expect(thresholdMarks(thresholds, 'off', 'yAxis', { min: 0, max: 100 })).toEqual({});
    expect(thresholdMarks(thresholds, undefined, 'yAxis', { min: 0, max: 100 })).toEqual({});
  });

  it('draws one line per step above the base', () => {
    const marks = thresholdMarks(thresholds, 'dashed', 'yAxis', { min: 0, max: 100 });
    expect(marks.markArea).toBeUndefined();
    expect(marks.markLine?.data).toEqual([
      { yAxis: 50, lineStyle: { color: 'orange', type: 'dashed', width: 1.5 } },
      { yAxis: 80, lineStyle: { color: 'red', type: 'dashed', width: 1.5 } }
    ]);
  });

  it('fills a region per step, clipped to the axis range', () => {
    const marks = thresholdMarks(thresholds, 'area', 'xAxis', { min: 20, max: 90 });
    expect(marks.markLine).toBeUndefined();
    expect(marks.markArea?.data).toEqual([
      [{ xAxis: 20, itemStyle: { color: 'green', opacity: 0.12 } }, { xAxis: 50 }],
      [{ xAxis: 50, itemStyle: { color: 'orange', opacity: 0.12 } }, { xAxis: 80 }],
      [{ xAxis: 80, itemStyle: { color: 'red', opacity: 0.12 } }, { xAxis: 90 }]
    ]);
  });

  it('measures the extent of some columns, widened by explicit bounds', () => {
    const rows = [
      { a: 5, b: 1 },
      { a: 9, b: null }
    ];
    expect(valueExtent(rows, ['a', 'b'])).toEqual({ min: 1, max: 9 });
    expect(valueExtent(rows, ['a'], { max: 100 })).toEqual({ min: 5, max: 100 });
    expect(valueExtent([], ['a'])).toBeNull();
  });
});
