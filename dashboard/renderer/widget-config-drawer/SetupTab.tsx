import type {
  DashboardWidgetType,
  DashboardWidgetOptions,
  DataTransformation,
  DashboardWidgetOutput
} from '@shared/types/query.types';
import type { HostConnectionSummary } from '@host/renderer/query';
import { Combobox, MultiSelectCombobox, SegmentedControl } from '@host/renderer/ui';
import { getConnectionCapabilities, offersQueryModeChoice } from '@host/renderer/dialects';
import {
  DatasourceOption,
  ChartTypeOption,
  TimeRangeOption,
  RefreshOption,
  MaxRowsOption
} from './options';
import { TransformationEditor } from './TransformationEditor';
import { mappingFieldsFor, type MappingSlot } from './dataMappings';
import { detectWidgetType } from '@ext/dashboard/renderer/utils/dashboard';

interface SetupTabProps {
  type: DashboardWidgetType;
  setType: (t: DashboardWidgetType) => void;
  output?: DashboardWidgetOutput | null;
  connectionId: string;
  database: string;
  setSource: (source: { connectionId: string; database: string }) => void;
  configs: readonly HostConnectionSummary[];
  xAxisColumn: string;
  setXAxisColumn: (col: string) => void;
  yAxisColumns: string[];
  setYAxisColumns: (cols: string[]) => void;
  labelColumn: string;
  setLabelColumn: (col: string) => void;
  valueColumn: string;
  setValueColumn: (col: string) => void;
  availableColumns: string[];
  options?: DashboardWidgetOptions;
  setOptions?: (opts: DashboardWidgetOptions) => void;
  timeRange: string;
  setTimeRange: (tr: string) => void;
  refreshInterval: string;
  setRefreshInterval: (ri: string) => void;
  transformations: DataTransformation[];
  setTransformations: (t: DataTransformation[]) => void;
  timeRangeOptions: { value: string; label: string }[];
  refreshOptions: { value: string; label: string }[];
  dashboardTimeRange?: string;
  dashboardRefreshInterval?: string;
  dashboardTimezone?: string;
  maxRows?: number;
  setMaxRows?: (val: number | undefined) => void;
  queryMode?: 'sql' | 'esql';
  setQueryMode?: (mode: 'sql' | 'esql') => void;
  offersQueryModes?: boolean;
}

export function SetupTab({
  type,
  setType,
  output,
  connectionId,
  database,
  setSource,
  configs,
  xAxisColumn,
  setXAxisColumn,
  yAxisColumns,
  setYAxisColumns,
  labelColumn,
  setLabelColumn,
  valueColumn,
  setValueColumn,
  availableColumns,
  options,
  setOptions,
  timeRange,
  setTimeRange,
  refreshInterval,
  setRefreshInterval,
  transformations,
  setTransformations,
  timeRangeOptions,
  refreshOptions,
  dashboardTimeRange,
  dashboardRefreshInterval,
  dashboardTimezone,
  maxRows,
  setMaxRows,
  queryMode,
  setQueryMode,
  offersQueryModes
}: SetupTabProps) {
  // Widgets always run read-only; engines without a native read-only mode rely on the SQL
  // analysis alone, which the user is told here.
  const selected = configs.find(c => c.id === connectionId);
  const lexicalOnly =
    selected !== undefined &&
    getConnectionCapabilities(selected.dialect).nativeReadOnlyMode === 'none';
  const selectedOffersQueryModes =
    offersQueryModes ?? (selected !== undefined && offersQueryModeChoice(selected.dialect));

  // Auto-detect maps columns for the type it would draw.
  const effectiveType = type === 'auto' ? detectWidgetType(output || null) : type;
  const mappingFields = mappingFieldsFor(effectiveType);

  const optionKey: Partial<Record<MappingSlot, keyof DashboardWidgetOptions>> = {
    group: 'timelineGroupColumn',
    open: 'candleOpenColumn',
    high: 'candleHighColumn',
    low: 'candleLowColumn',
    close: 'candleCloseColumn',
    volume: 'candleVolumeColumn'
  };

  const mappingValue = (slot: MappingSlot): string => {
    switch (slot) {
      case 'x':
        return xAxisColumn;
      case 'y':
        return yAxisColumns[0] ?? '';
      case 'label':
        return labelColumn;
      case 'value':
        return valueColumn;
      default: {
        const key = optionKey[slot];
        const v = key ? options?.[key] : undefined;
        return typeof v === 'string' ? v : '';
      }
    }
  };

  const setMappingValue = (slot: MappingSlot, col: string) => {
    switch (slot) {
      case 'x':
        return setXAxisColumn(col);
      case 'y':
        return setYAxisColumns(col ? [col] : []);
      case 'label':
        return setLabelColumn(col);
      case 'value':
        return setValueColumn(col);
      default: {
        const key = optionKey[slot];
        if (key && setOptions) setOptions({ ...(options ?? {}), [key]: col || undefined });
      }
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      {/* 1. Datasource Connection & Database */}
      <DatasourceOption
        connectionId={connectionId}
        database={database}
        onChange={setSource}
        configs={configs}
      />
      {lexicalOnly && (
        <p className="text-text-muted -mt-2 text-xs" data-testid="widget-readonly-note">
          Widget queries are read-only. This database type has no engine-level read-only mode, so
          they are checked by SQL analysis only.
        </p>
      )}

      {/* 1b. Query Language (only where the dialect offers more than SQL) */}
      {selectedOffersQueryModes && setQueryMode && (
        <div className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-3">
          <SegmentedControl<'sql' | 'esql'>
            label="Query language"
            value={queryMode ?? 'sql'}
            onChange={setQueryMode}
            options={[
              { value: 'sql', label: 'SQL' },
              { value: 'esql', label: 'ES|QL' }
            ]}
          />
        </div>
      )}

      {/* 2. Chart type */}
      <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
        <span className="text-text-secondary text-xs font-semibold">Chart Type</span>
        <ChartTypeOption type={type} setType={setType} output={output} />
      </div>

      {/* 3. Data mappings: only the columns this chart type reads, named for what they do */}
      {mappingFields.length > 0 && (
        <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-text-secondary text-xs font-semibold">Data Mappings</span>
            {availableColumns.length === 0 && (
              <span className="text-text-muted text-[10px]">Run the query to list its columns</span>
            )}
          </div>

          {mappingFields.map(field => (
            <div key={field.slot} className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] uppercase">{field.label}</label>
              {field.slot === 'series' ? (
                <MultiSelectCombobox
                  options={availableColumns.map(col => ({
                    value: col,
                    label: col
                  }))}
                  selectedValues={yAxisColumns}
                  onChange={setYAxisColumns}
                  placeholder="Choose columns..."
                />
              ) : (
                <Combobox
                  options={[
                    {
                      value: '',
                      label: field.optional ? '(Automatic)' : '-- Choose column --'
                    },
                    ...availableColumns.map(col => ({
                      value: col,
                      label: col
                    }))
                  ]}
                  value={mappingValue(field.slot)}
                  onChange={val => setMappingValue(field.slot, val)}
                />
              )}
              {field.hint && <span className="text-text-muted text-[10px]">{field.hint}</span>}
            </div>
          ))}
        </div>
      )}

      {/* 4. Time Range & Refresh Controls */}
      <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
        <span className="text-text-secondary text-xs font-semibold">Time & Refresh Controls</span>
        <div className="flex flex-col gap-3.5">
          <TimeRangeOption
            timeRange={timeRange}
            setTimeRange={setTimeRange}
            timeRangeOptions={timeRangeOptions}
            dashboardTimeRange={dashboardTimeRange}
            dashboardTimezone={dashboardTimezone}
          />
          <RefreshOption
            refreshInterval={refreshInterval}
            setRefreshInterval={setRefreshInterval}
            refreshOptions={refreshOptions}
            dashboardRefreshInterval={dashboardRefreshInterval}
          />
          <MaxRowsOption maxRows={maxRows} setMaxRows={setMaxRows} />
        </div>
      </div>

      {/* 5. Data Transformations */}
      <TransformationEditor
        transformations={transformations}
        setTransformations={setTransformations}
        availableColumns={availableColumns}
      />
    </div>
  );
}
