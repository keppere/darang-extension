import React from 'react';
import {
  Sparkles,
  TrendingUp,
  LineChart,
  AreaChart,
  BarChart2,
  BarChart3,
  PieChart,
  Gauge,
  Table,
  ScrollText,
  Type,
  Grid3x3,
  GanttChart,
  LayoutGrid,
  ScatterChart,
  Radar,
  Filter,
  CandlestickChart,
  Rows3
} from 'lucide-react';
import type { DashboardWidgetType } from '@shared/types/query.types';
import { CHART_THUMBNAILS } from './chartThumbnails';

export interface ChartItem {
  value: DashboardWidgetType;
  label: string;
  /** One line on what the chart is for, shown in the picker and matched by its search. */
  description: string;
  /** Other words people search for. */
  keywords?: string;
  icon: React.ReactNode;
  svg: React.ReactNode;
}

interface CategoryGroup {
  name: string;
  items: ChartItem[];
}

const ICON = 14;

const item = (
  value: DashboardWidgetType,
  label: string,
  description: string,
  icon: React.ReactNode,
  keywords?: string
): ChartItem => ({
  value,
  label,
  description,
  keywords,
  icon,
  svg: CHART_THUMBNAILS[value]
});

/**
 * Every chart type a widget can be, grouped by what the chart is for. Types left out are
 * aliases a saved widget may still carry (pie3d is drawn as a pie, xy as a scatter): they keep rendering.
 */
export const CHART_CATEGORIES: CategoryGroup[] = [
  {
    name: 'Suggested',
    items: [
      item(
        'auto',
        'Auto-detect',
        'Picks a chart from the shape of the result',
        <Sparkles size={ICON} />,
        'suggest'
      ),
      item(
        'timeseries',
        'Time series',
        'Values over time on a real time axis',
        <TrendingUp size={ICON} />,
        'graph trend'
      ),
      item(
        'stat',
        'Stat',
        'One big number with an optional sparkline and change',
        <TrendingUp size={ICON} />,
        'single value kpi metric'
      ),
      item(
        'table',
        'Table',
        'The rows as they come, with value mappings',
        <Table size={ICON} />,
        'grid rows'
      )
    ]
  },
  {
    name: 'Lines & areas',
    items: [
      item('line', 'Line', 'Series over categories joined by lines', <LineChart size={ICON} />),
      item(
        'smoothline',
        'Smooth line',
        'A line chart with curved segments',
        <LineChart size={ICON} />,
        'spline curve'
      ),
      item('area', 'Area', 'A line chart filled to the axis', <AreaChart size={ICON} />),
      item(
        'stackedarea',
        'Stacked area',
        'Areas stacked on each other to show the total',
        <AreaChart size={ICON} />
      ),
      item(
        'stackedarea100',
        'Stacked area 100%',
        'Each series as a share of the total',
        <AreaChart size={ICON} />,
        'percent'
      ),
      item(
        'steppedarea',
        'Stepped area',
        'Values that hold until the next change',
        <AreaChart size={ICON} />,
        'step'
      ),
      item(
        'stackedsteppedarea',
        'Stacked stepped',
        'Stepped areas stacked on each other',
        <AreaChart size={ICON} />,
        'step'
      ),
      item(
        'stackedsteppedarea100',
        'Stepped 100%',
        'Stepped areas as shares of the total',
        <AreaChart size={ICON} />,
        'step percent'
      ),
      item(
        'combo',
        'Combo',
        'Bars and lines on one axis, alternating per series',
        <BarChart3 size={ICON} />,
        'mixed bar line'
      )
    ]
  },
  {
    name: 'Bars & columns',
    items: [
      item(
        'column',
        'Column',
        'Vertical bars per category',
        <BarChart2 size={ICON} />,
        'bar chart'
      ),
      item(
        'stackedcolumn',
        'Stacked column',
        'Columns stacked per category',
        <BarChart2 size={ICON} />
      ),
      item(
        'stackedcolumn100',
        'Column 100%',
        'Stacked columns as shares of the total',
        <BarChart2 size={ICON} />,
        'percent'
      ),
      item(
        'bar',
        'Bar',
        'Horizontal bars, good for long labels',
        <BarChart3 size={ICON} />,
        'horizontal'
      ),
      item(
        'stackedbar',
        'Stacked bar',
        'Horizontal bars stacked per category',
        <BarChart3 size={ICON} />,
        'horizontal'
      ),
      item(
        'stackedbar100',
        'Bar 100%',
        'Stacked bars as shares of the total',
        <BarChart3 size={ICON} />,
        'horizontal percent'
      )
    ]
  },
  {
    name: 'Single value & gauges',
    items: [
      item(
        'gauge',
        'Gauge',
        'One value on a dial, colored by thresholds',
        <Gauge size={ICON} />,
        'dial meter'
      ),
      item(
        'bargauge',
        'Bar gauge',
        'One bar per row, filled toward a max',
        <Rows3 size={ICON} />,
        'progress lcd'
      )
    ]
  },
  {
    name: 'Parts of a whole',
    items: [
      item('pie', 'Pie', 'Slices of a total', <PieChart size={ICON} />),
      item(
        'doughnut',
        'Donut',
        'A pie with a hole in the middle',
        <PieChart size={ICON} />,
        'doughnut ring'
      ),
      item('treemap', 'Treemap', 'Nested rectangles sized by value', <LayoutGrid size={ICON} />),
      item(
        'funnel',
        'Funnel',
        'Stages that narrow, like a sales pipeline',
        <Filter size={ICON} />,
        'conversion'
      )
    ]
  },
  {
    name: 'Status over time',
    items: [
      item(
        'statetimeline',
        'State timeline',
        'How states change over time, one row per item',
        <GanttChart size={ICON} />,
        'status gantt uptime discrete'
      ),
      item(
        'statushistory',
        'Status history',
        'A grid of states, one cell per time and item',
        <Grid3x3 size={ICON} />,
        'status grid periodic'
      ),
      item(
        'heatmap',
        'Heatmap',
        'A grid colored by how big each value is',
        <Grid3x3 size={ICON} />,
        'matrix density'
      )
    ]
  },
  {
    name: 'Distribution & correlation',
    items: [
      item(
        'histogram',
        'Histogram',
        'How values spread across buckets',
        <BarChart2 size={ICON} />,
        'distribution bins buckets'
      ),
      item(
        'scatter',
        'Scatter (XY)',
        'Points by two numbers, with bubbles and trend lines',
        <ScatterChart size={ICON} />,
        'xy bubble correlation regression'
      ),
      item(
        'radar',
        'Radar',
        'Several measures per item on spokes',
        <Radar size={ICON} />,
        'spider web'
      )
    ]
  },
  {
    name: 'Financial',
    items: [
      item(
        'candlestick',
        'Candlestick',
        'Open, high, low and close per period, with volume',
        <CandlestickChart size={ICON} />,
        'ohlc stock price'
      )
    ]
  },
  {
    name: 'Text & logs',
    items: [
      item(
        'logs',
        'Logs',
        'Log lines colored by level',
        <ScrollText size={ICON} />,
        'events messages'
      ),
      item('text', 'Text', 'Markdown text', <Type size={ICON} />, 'markdown note')
    ]
  }
];

/** Every picker item, in picker order. */
export const ALL_CHART_ITEMS: ChartItem[] = CHART_CATEGORIES.flatMap(c => c.items);

/** Types a saved widget may carry that the picker lists under the type they draw as. */
const ALIASES: Partial<Record<DashboardWidgetType, DashboardWidgetType>> = {
  pie3d: 'pie',
  xy: 'scatter',
  metric: 'stat'
};

/** The picker item that stands for a type. */
export function chartItemFor(type: DashboardWidgetType): ChartItem {
  const target = ALIASES[type] ?? type;
  return ALL_CHART_ITEMS.find(i => i.value === target) ?? ALL_CHART_ITEMS[0];
}

/** Picker items whose label, description or keywords hold every word of the query. */
export function searchChartItems(query: string): ChartItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ALL_CHART_ITEMS;
  return ALL_CHART_ITEMS.filter(i => {
    const hay = `${i.label} ${i.description} ${i.keywords ?? ''} ${i.value}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}
