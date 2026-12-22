import type { DashboardWidgetOutput } from '@shared/types/query.types';

export type DatasetSourceType = 'database' | 'api' | 'csv' | 'json' | 'custom';

export type FieldDataType = 'string' | 'number' | 'boolean' | 'date' | 'unknown';

export interface FieldMetadata {
  name: string;
  type: FieldDataType;
  nullable?: boolean;
}

export interface UnifiedChartSeries {
  id?: string;
  name: string;
  type?: string;
  data: (number | null)[];
}

export interface UnifiedChartDataset {
  /** Metadata describing data source and fields */
  meta: {
    sourceType: DatasetSourceType;
    totalRows: number;
    fields: FieldMetadata[];
  };

  /** Column dimension names (e.g. ['date', 'sales', 'region']) */
  dimensions: string[];

  /** Categorical/Temporal values list for X-axis labels */
  categories: unknown[];

  /** Extracted series ready for chart rendering */
  series: UnifiedChartSeries[];

  /** Standard normalized row objects */
  sourceRows: Record<string, unknown>[];
}

/** Raw input formats accepted by the converter */
export type RawDatasetInput =
  | DashboardWidgetOutput
  | Record<string, unknown>[]
  | { data?: unknown; rows?: unknown[]; fields?: unknown[] }
  | string
  | null
  | undefined;

export interface DatasetConverterOptions {
  sourceType?: DatasetSourceType;
  xAxisColumn?: string;
  yAxisColumns?: string[];
  labelColumn?: string;
  valueColumn?: string;
  delimiter?: string;
  hasHeader?: boolean;
}
