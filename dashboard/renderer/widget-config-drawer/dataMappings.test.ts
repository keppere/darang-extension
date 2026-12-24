import { describe, expect, it } from 'vitest';
import { mappingFieldsFor } from './dataMappings';

const slots = (type: Parameters<typeof mappingFieldsFor>[0]) =>
  mappingFieldsFor(type).map(f => f.slot);

describe('mappingFieldsFor', () => {
  it('asks axis charts for a category or time and value series', () => {
    expect(slots('line')).toEqual(['x', 'series']);
    expect(slots('stackedbar100')).toEqual(['x', 'series']);
    expect(mappingFieldsFor('timeseries')[0].label).toBe('Time');
  });

  it('asks charts of parts for a name and a size, named for the chart', () => {
    expect(slots('pie')).toEqual(['label', 'value']);
    expect(mappingFieldsFor('funnel').map(f => f.label)).toEqual(['Stage name', 'Stage size']);
  });

  it('asks single-value charts for the value only', () => {
    expect(slots('stat')).toEqual(['value']);
    expect(slots('gauge')).toEqual(['value']);
    expect(slots('histogram')).toEqual(['value']);
  });

  it('asks a heatmap for both axes and the cell value', () => {
    expect(slots('heatmap')).toEqual(['x', 'y', 'value']);
  });

  it('asks timelines for time, state columns and an optional row name', () => {
    expect(slots('statetimeline')).toEqual(['x', 'series', 'group']);
    expect(slots('statushistory')).toEqual(['x', 'series', 'group']);
    expect(mappingFieldsFor('statushistory')[2].optional).toBe(true);
  });

  it('asks a candlestick for its prices and volume', () => {
    expect(slots('candlestick')).toEqual(['x', 'open', 'high', 'low', 'close', 'volume']);
  });

  it('asks tables, logs and text for nothing', () => {
    expect(slots('table')).toEqual([]);
    expect(slots('logs')).toEqual([]);
    expect(slots('text')).toEqual([]);
  });
});
