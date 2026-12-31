import { useMemo } from 'react';
import type {
  DashboardWidgetType,
  DashboardWidgetOptions,
  ThresholdStep,
  DashboardWidgetOutput,
  ValueMapping
} from '@shared/types/query.types';
import { detectWidgetType } from '@ext/dashboard/renderer/utils/dashboard';
import { resolveCssColor, resolveChartColorPalette } from '@host/renderer/themeColors';
import { StatCardCustomizeOptions } from './options';
import {
  LINE_TYPES,
  BAR_TYPES,
  PIE_TYPES,
  SERIES_COLOR_TYPES,
  AXIS_TYPES,
  ECHARTS_TYPES,
  STANDARD_OPTION_TYPES,
  THRESHOLD_TYPES,
  THRESHOLD_DISPLAY_TYPES,
  VALUE_MAPPING_TYPES,
  thresholdUsage,
  StandardOptionsSection,
  ThresholdsSection,
  ValueMappingsSection,
  TimelineOptionsSection,
  useThemeSwatches,
  ChartStyleSection,
  TitlesSection,
  LineOptionsSection,
  BarOptionsSection,
  PieOptionsSection,
  GaugeOptionsSection,
  ScatterOptionsSection,
  HeatmapOptionsSection,
  RadarOptionsSection,
  FunnelOptionsSection,
  TreemapOptionsSection,
  CandlestickOptionsSection,
  BarGaugeOptionsSection,
  TableOptionsSection,
  LogsOptionsSection,
  SeriesSection,
  LegendSection,
  HorizontalAxisSection,
  VerticalAxisSection,
  GridlinesSection
} from './customize';

export { useThemeSwatches } from './customize';

export interface CustomizeTabProps {
  type: DashboardWidgetType;
  output?: DashboardWidgetOutput | null;
  title: string;
  setTitle: (t: string) => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  openAccordions: Record<string, boolean>;
  toggleAccordion: (key: string) => void;
  unit: string;
  setUnit: (u: string) => void;
  decimals: number | undefined;
  setDecimals: (d: number | undefined) => void;
  minBound: string;
  setMinBound: (v: string) => void;
  maxBound: string;
  setMaxBound: (v: string) => void;
  thresholdMode: 'absolute' | 'percentage';
  setThresholdMode: (m: 'absolute' | 'percentage') => void;
  thresholdSteps: ThresholdStep[];
  setThresholdSteps: (steps: ThresholdStep[]) => void;
  mappings: ValueMapping[];
  setMappings: (mappings: ValueMapping[]) => void;
  legendShow: boolean;
  setLegendShow: (s: boolean) => void;
  legendMode: 'list' | 'table';
  setLegendMode: (m: 'list' | 'table') => void;
  legendPlacement: 'top' | 'bottom' | 'left' | 'right';
  setLegendPlacement: (p: 'top' | 'bottom' | 'left' | 'right') => void;
  legendCalcs: ('avg' | 'min' | 'max' | 'sum' | 'last' | 'count')[];
  setLegendCalcs: (c: ('avg' | 'min' | 'max' | 'sum' | 'last' | 'count')[]) => void;
  xAxisColumn: string;
  setXAxisColumn: (col: string) => void;
  availableColumns: string[];
  unitOptions: { value: string; label: string }[];
  colorPalettes: { value: string; label: string }[];
  seriesColorKeys: string[];
}

export function CustomizeTab({
  type,
  output,
  title,
  setTitle,
  options,
  setOptions,
  openAccordions,
  toggleAccordion,
  unit,
  setUnit,
  decimals,
  setDecimals,
  minBound,
  setMinBound,
  maxBound,
  setMaxBound,
  thresholdMode,
  setThresholdMode,
  thresholdSteps,
  setThresholdSteps,
  mappings,
  setMappings,
  legendShow,
  setLegendShow,
  legendMode,
  setLegendMode,
  legendPlacement,
  setLegendPlacement,
  legendCalcs,
  setLegendCalcs,
  xAxisColumn,
  setXAxisColumn,
  availableColumns,
  unitOptions,
  colorPalettes,
  seriesColorKeys
}: CustomizeTabProps) {
  const themeSwatches = useThemeSwatches();

  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  // The color each series/slice actually renders with when it has no explicit
  // override — shown as the picker's swatch instead of a blank "None" state.
  const paletteColors = useMemo(
    () => resolveChartColorPalette(options.colorPalette).map(c => resolveCssColor(c)),
    [options.colorPalette]
  );

  // An auto-detected widget is customized as the chart it draws.
  const effectiveType = type === 'auto' ? detectWidgetType(output || null) : type;

  const valueMappings = (
    <ValueMappingsSection
      isOpen={openAccordions.valueMappings}
      onToggle={() => toggleAccordion('valueMappings')}
      mappings={mappings}
      setMappings={setMappings}
    />
  );

  if (effectiveType === 'stat' || effectiveType === 'metric') {
    return (
      <div className="flex flex-col">
        <StatCardCustomizeOptions
          title={title}
          setTitle={setTitle}
          options={options}
          opt={opt}
          openAccordions={openAccordions}
          toggleAccordion={toggleAccordion}
          unit={unit}
          setUnit={setUnit}
          thresholdMode={thresholdMode}
          setThresholdMode={setThresholdMode}
          thresholdSteps={thresholdSteps}
          setThresholdSteps={setThresholdSteps}
        />
        {valueMappings}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {/* ── 1. Chart Style ─────────────────────────────────── */}
      <ChartStyleSection
        isOpen={openAccordions.chartStyle}
        onToggle={() => toggleAccordion('chartStyle')}
        options={options}
        setOptions={setOptions}
        themeSwatches={themeSwatches}
        colorPalettes={colorPalettes}
        isChart={effectiveType !== 'text'}
      />

      {/* ── 2. Chart & axis titles ─────────────────────────── */}
      <TitlesSection
        isOpen={openAccordions.titles}
        onToggle={() => toggleAccordion('titles')}
        type={effectiveType}
        title={title}
        setTitle={setTitle}
        options={options}
        setOptions={setOptions}
        themeSwatches={themeSwatches}
      />

      {/* ── 3. Line / Area / Timeseries Options ────────────── */}
      {LINE_TYPES.includes(effectiveType) && (
        <LineOptionsSection
          isOpen={openAccordions.lineOptions}
          onToggle={() => toggleAccordion('lineOptions')}
          type={effectiveType}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 4. Bar / Column Options ─────────────────────────── */}
      {BAR_TYPES.includes(effectiveType) && (
        <BarOptionsSection
          isOpen={openAccordions.barOptions}
          onToggle={() => toggleAccordion('barOptions')}
          type={effectiveType}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 5. Pie / Doughnut Options ───────────────────────── */}
      {PIE_TYPES.includes(effectiveType) && (
        <PieOptionsSection
          isOpen={openAccordions.pieOptions}
          onToggle={() => toggleAccordion('pieOptions')}
          type={effectiveType}
          options={options}
          setOptions={setOptions}
          themeSwatches={themeSwatches}
        />
      )}

      {/* ── 6. Gauge Options ────────────────────────────────── */}
      {effectiveType === 'gauge' && (
        <GaugeOptionsSection
          isOpen={openAccordions.gaugeOptions}
          onToggle={() => toggleAccordion('gaugeOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 7. Scatter / XY Options ─────────────────────────── */}
      {['scatter', 'xy'].includes(effectiveType) && (
        <ScatterOptionsSection
          isOpen={openAccordions.scatterOptions}
          onToggle={() => toggleAccordion('scatterOptions')}
          options={options}
          setOptions={setOptions}
          availableColumns={availableColumns}
        />
      )}

      {/* ── 8. Heatmap Options ──────────────────────────────── */}
      {effectiveType === 'heatmap' && (
        <HeatmapOptionsSection
          isOpen={openAccordions.heatmapOptions}
          onToggle={() => toggleAccordion('heatmapOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 9. Radar Options ────────────────────────────────── */}
      {effectiveType === 'radar' && (
        <RadarOptionsSection
          isOpen={openAccordions.radarOptions}
          onToggle={() => toggleAccordion('radarOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 10. Funnel Options ──────────────────────────────── */}
      {effectiveType === 'funnel' && (
        <FunnelOptionsSection
          isOpen={openAccordions.funnelOptions}
          onToggle={() => toggleAccordion('funnelOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 11. Treemap Options ─────────────────────────────── */}
      {effectiveType === 'treemap' && (
        <TreemapOptionsSection
          isOpen={openAccordions.treemapOptions}
          onToggle={() => toggleAccordion('treemapOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 12. Candlestick Options ─────────────────────────── */}
      {effectiveType === 'candlestick' && (
        <CandlestickOptionsSection
          isOpen={openAccordions.candleOptions}
          onToggle={() => toggleAccordion('candleOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 14. Bar Gauge Options ───────────────────────────── */}
      {effectiveType === 'bargauge' && (
        <BarGaugeOptionsSection
          isOpen={openAccordions.barGaugeOptions}
          onToggle={() => toggleAccordion('barGaugeOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 15. Table Options ───────────────────────────────── */}
      {effectiveType === 'table' && (
        <TableOptionsSection
          isOpen={openAccordions.tableOptions}
          onToggle={() => toggleAccordion('tableOptions')}
          options={options}
          setOptions={setOptions}
          availableColumns={availableColumns}
        />
      )}

      {/* ── 16. Logs Options ────────────────────────────────── */}
      {effectiveType === 'logs' && (
        <LogsOptionsSection
          isOpen={openAccordions.logsOptions}
          onToggle={() => toggleAccordion('logsOptions')}
          options={options}
          setOptions={setOptions}
          availableColumns={availableColumns}
        />
      )}

      {/* ── 16b. State timeline / status history options ──── */}
      {(effectiveType === 'statetimeline' || effectiveType === 'statushistory') && (
        <TimelineOptionsSection
          isOpen={openAccordions.timelineOptions}
          onToggle={() => toggleAccordion('timelineOptions')}
          type={effectiveType}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 16c. Standard options (unit, decimals) for charts without a value axis ── */}
      {STANDARD_OPTION_TYPES.includes(effectiveType) && (
        <StandardOptionsSection
          isOpen={openAccordions.standardOptions}
          onToggle={() => toggleAccordion('standardOptions')}
          unit={unit}
          setUnit={setUnit}
          unitOptions={unitOptions}
          decimals={decimals}
          setDecimals={setDecimals}
          showBounds={effectiveType === 'statetimeline' || effectiveType === 'statushistory'}
          minBound={minBound}
          setMinBound={setMinBound}
          maxBound={maxBound}
          setMaxBound={setMaxBound}
        />
      )}

      {/* ── 16d. Thresholds ─────────────────────────────────── */}
      {THRESHOLD_TYPES.includes(effectiveType) && (
        <ThresholdsSection
          isOpen={openAccordions.thresholds}
          onToggle={() => toggleAccordion('thresholds')}
          thresholdMode={thresholdMode}
          setThresholdMode={setThresholdMode}
          thresholdSteps={thresholdSteps}
          setThresholdSteps={setThresholdSteps}
          offersDisplay={THRESHOLD_DISPLAY_TYPES.includes(effectiveType)}
          usage={thresholdUsage(effectiveType)}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 16e. Value mappings ─────────────────────────────── */}
      {VALUE_MAPPING_TYPES.includes(effectiveType) && valueMappings}

      {/* ── 17. Series (colors, line style, points, data labels) ─── */}
      {SERIES_COLOR_TYPES.includes(effectiveType) && (
        <SeriesSection
          isOpen={openAccordions.series}
          onToggle={() => toggleAccordion('series')}
          type={effectiveType}
          options={options}
          setOptions={setOptions}
          seriesColorKeys={seriesColorKeys}
          paletteColors={paletteColors}
          themeSwatches={themeSwatches}
        />
      )}

      {/* ── 18. Legend ──────────────────────────────────────── */}
      {ECHARTS_TYPES.includes(effectiveType) && (
        <LegendSection
          isOpen={openAccordions.legend}
          onToggle={() => toggleAccordion('legend')}
          legendShow={legendShow}
          setLegendShow={setLegendShow}
          legendPlacement={legendPlacement}
          setLegendPlacement={setLegendPlacement}
          legendMode={legendMode}
          setLegendMode={setLegendMode}
          legendCalcs={legendCalcs}
          setLegendCalcs={setLegendCalcs}
        />
      )}

      {/* ── 19. Horizontal axis ─────────────────────────────── */}
      {AXIS_TYPES.includes(effectiveType) && (
        <HorizontalAxisSection
          isOpen={openAccordions.hAxis}
          onToggle={() => toggleAccordion('hAxis')}
          xAxisColumn={xAxisColumn}
          setXAxisColumn={setXAxisColumn}
          availableColumns={availableColumns}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 20. Vertical axis ───────────────────────────────── */}
      {AXIS_TYPES.includes(effectiveType) && effectiveType !== 'heatmap' && (
        <VerticalAxisSection
          isOpen={openAccordions.vAxis}
          onToggle={() => toggleAccordion('vAxis')}
          unit={unit}
          setUnit={setUnit}
          unitOptions={unitOptions}
          decimals={decimals}
          setDecimals={setDecimals}
          minBound={minBound}
          setMinBound={setMinBound}
          maxBound={maxBound}
          setMaxBound={setMaxBound}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 21. Gridlines & ticks ───────────────────────────── */}
      {AXIS_TYPES.includes(effectiveType) && (
        <GridlinesSection
          isOpen={openAccordions.gridlines}
          onToggle={() => toggleAccordion('gridlines')}
          type={effectiveType}
          options={options}
          setOptions={setOptions}
        />
      )}
    </div>
  );
}
