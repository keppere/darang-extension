import type * as echarts from 'echarts';
import type { DashboardWidgetOptions, FieldConfig } from '@shared/types/query.types';
import type { UnifiedChartDataset } from '../dataset/dataset.types';

/** One scalar of a chart data point: ECharts' own `OptionDataValue`, which it does not export. */
export type ChartDataValue = Extract<
  echarts.DefaultLabelFormatterCallbackParams['value'],
  unknown[]
>[number];

export interface DashboardWidgetField {
  name: string;
  type?: string;
}

export interface ChartBuilderContext {
  title: string;
  effectiveType: string;
  rows: Record<string, unknown>[];
  fields: DashboardWidgetField[];
  unifiedDataset?: UnifiedChartDataset;
  xAxisColumn?: string;
  yAxisColumns?: string[];
  labelColumn?: string;
  valueColumn?: string;
  options?: DashboardWidgetOptions;
  fieldConfig?: FieldConfig;
  chartColors: string[];
  /** Resolve the display color for a named series/category — override if set, else palette-by-index. */
  getSeriesColor: (key: string, index: number) => string;
  baseOption: echarts.EChartsOption;
}
