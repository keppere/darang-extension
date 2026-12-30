import type {
  DashboardWidgetType,
  DashboardWidgetOptions,
  DataTransformation,
  DashboardWidgetOutput,
  DashboardWidgetSource
} from '@shared/types/query.types';
import type { HostConnectionSummary } from '@host/renderer/query';
import { Combobox, MultiSelectCombobox } from '@host/renderer/ui';
import {
  DataFromOption,
  ChartTypeOption,
  TimeRangeOption,
  RefreshOption,
  MaxRowsOption
} from './options';
import { QuerySourceSection } from './QuerySourceSection';
import { TransformationEditor } from './TransformationEditor';
import { mappingFieldsFor, type MappingSlot } from './dataMappings';
import { detectWidgetType, type WidgetQueryMode } from '@ext/dashboard/renderer/utils/dashboard';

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
  queryMode?: WidgetQueryMode;
  setQueryMode?: (mode: WidgetQueryMode) => void;
  offersQueryModes?: boolean;
  /** Set: the rows come from an extension instead of a query. */
  widgetSource?: DashboardWidgetSource;
  setWidgetSource?: (source: DashboardWidgetSource | undefined) => void;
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
  offersQueryModes,
  widgetSource,
  setWidgetSource
}: SetupTabProps) {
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
      {/* 1. Where the rows come from */}
      {setWidgetSource && <DataFromOption source={widgetSource} onChange={setWidgetSource} />}
      {!widgetSource && (
        <QuerySourceSection
          connectionId={connectionId}
          database={database}
          setSource={setSource}
          configs={configs}
          queryMode={queryMode}
          setQueryMode={setQueryMode}
          offersQueryModes={offersQueryModes}
        />
      )}

      {/* 2. Chart type */}
      <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
        <span className="text-text-secondary text-xs font-semibold">Chart Type</span>
        <ChartTypeOption type={type} setType={setType} output={output} />
      </div>

      {effectiveType === 'text' && setOptions && (
        <div className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-3">
          <label
            htmlFor="widget-markdown-text"
            className="text-text-secondary text-xs font-semibold"
          >
            Text
          </label>
          <textarea
            id="widget-markdown-text"
            rows={8}
            className="border-border bg-bg-base text-text-primary focus:ring-accent rounded border p-2 font-mono text-[11px] focus:ring-1 focus:outline-none"
            value={options?.markdownText ?? ''}
            onChange={e =>
              setOptions({ ...(options ?? {}), markdownText: e.target.value || undefined })
            }
            placeholder={'## Heading\n**Bold**, a [link](https://…), a list'}
          />
          <span className="text-text-muted text-[10px]">
            Markdown. Left empty, the widget shows the first value of its query.
          </span>
        </div>
      )}

      {/* 3. Data mappings: only the columns this chart type reads, named for what they do */}
      {mappingFields.length > 0 && (
        <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-text-secondary text-xs font-semibold">Data Mappings</span>
            {availableColumns.length === 0 && (
              <span className="text-text-muted text-[10px]">
                {widgetSource ? 'Run it to list its columns' : 'Run the query to list its columns'}
              </span>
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
          {!widgetSource && (
            <TimeRangeOption
              timeRange={timeRange}
              setTimeRange={setTimeRange}
              timeRangeOptions={timeRangeOptions}
              dashboardTimeRange={dashboardTimeRange}
              dashboardTimezone={dashboardTimezone}
            />
          )}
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
