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

export const ECHARTS_TYPES = [
  ...LINE_TYPES,
  ...BAR_TYPES,
  ...AREA_TYPES,
  ...PIE_TYPES,
  'gauge',
  'radar',
  'funnel',
  'treemap',
  'candlestick',
  'heatmap',
  'scatter',
  'xy',
  'statetimeline'
];
