import { describe, expect, it } from 'vitest';
import type { DashboardWidgetType } from '@shared/types/query.types';
import { ALL_CHART_ITEMS, chartItemFor, searchChartItems } from './chartCategoriesData';

// Every type a widget can be, except the aliases a saved widget may still carry (drawn as another type).
const PICKABLE: DashboardWidgetType[] = [
  'auto',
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
  'timeseries',
  'heatmap',
  'histogram',
  'statetimeline',
  'statushistory',
  'scatter',
  'stat',
  'gauge',
  'bargauge',
  'table',
  'logs',
  'text',
  'radar',
  'funnel',
  'treemap',
  'candlestick'
];

describe('chart picker', () => {
  it('offers every chart type once, each with a thumbnail and a description', () => {
    const values = ALL_CHART_ITEMS.map(i => i.value);
    expect([...values].sort()).toEqual([...PICKABLE].sort());
    for (const item of ALL_CHART_ITEMS) {
      expect(item.svg, item.value).toBeTruthy();
      expect(item.description.length, item.value).toBeGreaterThan(0);
    }
  });

  it('shows the type a saved widget carries, aliases as the type they draw as', () => {
    expect(chartItemFor('heatmap').value).toBe('heatmap');
    expect(chartItemFor('candlestick').value).toBe('candlestick');
    expect(chartItemFor('pie3d').value).toBe('pie');
    expect(chartItemFor('xy').value).toBe('scatter');
    expect(chartItemFor('metric').value).toBe('stat');
  });

  it('finds charts by name, description or keyword', () => {
    expect(searchChartItems('').length).toBe(ALL_CHART_ITEMS.length);
    expect(searchChartItems('status').map(i => i.value)).toEqual(
      expect.arrayContaining(['statetimeline', 'statushistory'])
    );
    expect(searchChartItems('ohlc').map(i => i.value)).toEqual(['candlestick']);
    expect(searchChartItems('nothing like this')).toEqual([]);
  });
});
