import type { DashboardWidgetOutput } from '@shared/types/query.types';
import type {
  UnifiedChartDataset,
  UnifiedChartSeries,
  FieldMetadata,
  FieldDataType,
  DatasetSourceType,
  RawDatasetInput,
  DatasetConverterOptions
} from './dataset.types';

/**
 * Infer field data type from sample values
 */
function inferFieldDataType(rows: Record<string, unknown>[], fieldName: string): FieldDataType {
  for (const row of rows) {
    const val = row[fieldName];
    if (val === null || val === undefined) continue;

    if (typeof val === 'number') return 'number';
    if (typeof val === 'boolean') return 'boolean';

    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!isNaN(Number(trimmed)) && trimmed !== '') return 'number';

      if ((trimmed.includes('-') || trimmed.includes('/')) && !isNaN(Date.parse(trimmed))) {
        return 'date';
      }
      return 'string';
    }
  }

  return 'unknown';
}

/**
 * Convert database query output (DashboardWidgetOutput / QueryResult format)
 */
function fromDatabaseOutput(
  output: DashboardWidgetOutput,
  options?: DatasetConverterOptions
): UnifiedChartDataset {
  const rows = output.rows || [];
  const rawFields = output.fields || [];

  const dimensions =
    rawFields.length > 0 ? rawFields.map(f => f.name) : rows.length > 0 ? Object.keys(rows[0]) : [];

  const fields: FieldMetadata[] = dimensions.map(dim => {
    const rawF = rawFields.find(f => f.name === dim);
    return {
      name: dim,
      type: rawF?.type
        ? rawF.type.toLowerCase().includes('int') ||
          rawF.type.toLowerCase().includes('float') ||
          rawF.type.toLowerCase().includes('decimal') ||
          rawF.type.toLowerCase().includes('double') ||
          rawF.type.toLowerCase().includes('num')
          ? 'number'
          : rawF.type.toLowerCase().includes('date') || rawF.type.toLowerCase().includes('time')
            ? 'date'
            : 'string'
        : inferFieldDataType(rows, dim),
      nullable: rawF?.nullable
    };
  });

  return buildUnifiedDataset('database', rows, fields, dimensions, options);
}

/**
 * Convert REST / GraphQL API response (Array of objects or wrapped object)
 */
function fromApiResponse(apiData: unknown, options?: DatasetConverterOptions): UnifiedChartDataset {
  let rows: Record<string, unknown>[] = [];

  if (Array.isArray(apiData)) {
    rows = apiData.filter(item => item && typeof item === 'object');
  } else if (apiData && typeof apiData === 'object') {
    const obj = apiData as Record<string, unknown>;
    if (Array.isArray(obj.data)) {
      rows = obj.data;
    } else if (Array.isArray(obj.items)) {
      rows = obj.items;
    } else if (Array.isArray(obj.results)) {
      rows = obj.results;
    } else if (Array.isArray(obj.rows)) {
      rows = obj.rows;
    } else {
      rows = [obj];
    }
  }

  const dimensions = rows.length > 0 ? Object.keys(rows[0]) : [];
  const fields: FieldMetadata[] = dimensions.map(dim => ({
    name: dim,
    type: inferFieldDataType(rows, dim)
  }));

  return buildUnifiedDataset('api', rows, fields, dimensions, options);
}

/**
 * Convert CSV text input into unified chart dataset
 */
function fromCsv(csvText: string, options?: DatasetConverterOptions): UnifiedChartDataset {
  const delimiter = options?.delimiter || ',';
  const lines = csvText
    .trim()
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0);

  if (lines.length === 0) {
    return buildUnifiedDataset('csv', [], [], [], options);
  }

  const header = lines[0].split(delimiter).map(h => h.trim().replace(/^["']|["']$/g, ''));
  const rows: Record<string, unknown>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split(delimiter).map(v => v.trim().replace(/^["']|["']$/g, ''));
    const row: Record<string, unknown> = {};

    header.forEach((col, idx) => {
      const rawVal = values[idx];
      if (rawVal !== undefined) {
        const num = Number(rawVal);
        row[col] = !isNaN(num) && rawVal !== '' ? num : rawVal;
      } else {
        row[col] = null;
      }
    });

    rows.push(row);
  }

  const dimensions = header;
  const fields: FieldMetadata[] = dimensions.map(dim => ({
    name: dim,
    type: inferFieldDataType(rows, dim)
  }));

  return buildUnifiedDataset('csv', rows, fields, dimensions, options);
}

/**
 * Convert generic JSON object / payload
 */
function fromGenericJson(jsonObj: unknown, options?: DatasetConverterOptions): UnifiedChartDataset {
  if (typeof jsonObj === 'string') {
    const str = jsonObj;
    try {
      jsonObj = JSON.parse(str);
    } catch {
      return fromCsv(str, options);
    }
  }

  if (jsonObj && typeof jsonObj === 'object') {
    if ('rows' in jsonObj && Array.isArray(jsonObj.rows)) {
      return fromDatabaseOutput(jsonObj as DashboardWidgetOutput, options);
    }
  }

  return fromApiResponse(jsonObj, options);
}

/**
 * Core Builder for UnifiedChartDataset structure
 */
function buildUnifiedDataset(
  sourceType: DatasetSourceType,
  rows: Record<string, unknown>[],
  fields: FieldMetadata[],
  dimensions: string[],
  options?: DatasetConverterOptions
): UnifiedChartDataset {
  const xCol = options?.xAxisColumn || dimensions[0] || '';
  const yCols =
    options?.yAxisColumns && options.yAxisColumns.length > 0
      ? options.yAxisColumns
      : dimensions.filter(d => d !== xCol);

  // Extract categories (X-axis labels)
  const categories: unknown[] = xCol
    ? rows.map(r => (r[xCol] !== undefined && r[xCol] !== null ? r[xCol] : ''))
    : [];

  // Build Series
  const series: UnifiedChartSeries[] = yCols.map(col => {
    const data = rows.map(r => {
      const val = r[col];
      if (val === null || val === undefined) return null;
      const num = Number(val);
      return isNaN(num) ? null : num;
    });

    return {
      id: col,
      name: col,
      data
    };
  });

  return {
    meta: {
      sourceType: options?.sourceType || sourceType,
      totalRows: rows.length,
      fields
    },
    dimensions,
    categories,
    series,
    sourceRows: rows
  };
}

/**
 * Centralized Adapter Entry point: Converts any raw dataset format to UnifiedChartDataset JSON format
 */
export function toUnifiedChartDataset(
  input: RawDatasetInput,
  options?: DatasetConverterOptions
): UnifiedChartDataset {
  if (!input) {
    return {
      meta: { sourceType: options?.sourceType || 'custom', totalRows: 0, fields: [] },
      dimensions: [],
      categories: [],
      series: [],
      sourceRows: []
    };
  }

  if (typeof input === 'string') {
    return fromGenericJson(input, options);
  }

  if (Array.isArray(input)) {
    return fromApiResponse(input, options);
  }

  if (typeof input === 'object') {
    // If input is already a UnifiedChartDataset
    if ('meta' in input && 'series' in input && 'dimensions' in input) {
      return input as UnifiedChartDataset;
    }

    if ('rows' in input && Array.isArray(input.rows)) {
      return fromDatabaseOutput(input as DashboardWidgetOutput, options);
    }

    return fromApiResponse(input, options);
  }

  return {
    meta: { sourceType: options?.sourceType || 'custom', totalRows: 0, fields: [] },
    dimensions: [],
    categories: [],
    series: [],
    sourceRows: []
  };
}
