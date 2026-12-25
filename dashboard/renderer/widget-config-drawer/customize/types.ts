// Chart type groups for conditional rendering
export const LINE_TYPES = [
  'line',
  'smoothline',
  'combo',
  'area',
  'stackedarea',
  'stackedarea100',
  'steppedarea',
  'stackedsteppedarea',
  'stackedsteppedarea100',
  'timeseries'
];

export const BAR_TYPES = [
  'column',
  'stackedcolumn',
  'stackedcolumn100',
  'bar',
  'stackedbar',
  'stackedbar100',
  'histogram'
];

export const PIE_TYPES = ['pie', 'doughnut', 'pie3d'];

export const AREA_TYPES = [
  'area',
  'stackedarea',
  'stackedarea100',
  'steppedarea',
  'stackedsteppedarea',
  'stackedsteppedarea100'
];

export const STACKABLE_TYPES = ['bar', 'column', 'line', 'area'];

// Chart types with named series/categories that can take an explicit color override.
// Histogram is excluded — it renders a single computed bin series, not user-named series.
export const SERIES_COLOR_TYPES = [
  ...LINE_TYPES,
  ...BAR_TYPES,
  ...PIE_TYPES,
  'scatter',
  'xy'
].filter(t => t !== 'histogram');

export const AXIS_TYPES = [
  ...LINE_TYPES,
  ...BAR_TYPES,
  ...AREA_TYPES,
  'scatter',
  'xy',
  'heatmap',
  'histogram'
];

// Every chart with an ECharts legend (a gauge has none to show).
export const ECHARTS_TYPES = [
  ...LINE_TYPES,
  ...BAR_TYPES,
  ...AREA_TYPES,
  ...PIE_TYPES,
  'radar',
  'funnel',
  'treemap',
  'candlestick',
  'heatmap',
  'scatter',
  'xy',
  'statetimeline',
  'statushistory'
];

// Charts without a value axis that still write numbers: they get Standard options (unit, decimals).
export const STANDARD_OPTION_TYPES = [
  ...PIE_TYPES,
  'gauge',
  'bargauge',
  'funnel',
  'treemap',
  'radar',
  'heatmap',
  'candlestick',
  'statetimeline',
  'statushistory'
];

// Line, area and bar charts can draw the threshold steps on the plot.
export const THRESHOLD_DISPLAY_TYPES = [...LINE_TYPES, ...BAR_TYPES].filter(t => t !== 'histogram');

// Charts whose colors can come from the threshold steps.
export const THRESHOLD_TYPES = [
  ...THRESHOLD_DISPLAY_TYPES,
  'gauge',
  'bargauge',
  'statetimeline',
  'statushistory'
];

// Charts that show value mappings' text and colors (the stat card has them too, in its own panel).
export const VALUE_MAPPING_TYPES = ['table', 'bargauge', 'statetimeline', 'statushistory'];

/** What the threshold steps color on a chart type, said under the steps. */
export function thresholdUsage(type: string): string | undefined {
  if (THRESHOLD_DISPLAY_TYPES.includes(type))
    return 'Drawn on the chart when Show thresholds is on.';
  if (type === 'gauge')
    return 'Colors the arc when “Color arc by threshold steps” is on (Gauge section).';
  if (type === 'bargauge')
    return 'Colors each bar when Bar color is “Threshold step of its value”.';
  if (type === 'statetimeline' || type === 'statushistory')
    return 'Colors numeric values when “Color values by” is threshold steps.';
  return undefined;
}
