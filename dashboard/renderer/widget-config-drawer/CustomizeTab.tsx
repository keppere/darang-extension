import { useMemo } from 'react';
import type {
  DashboardWidgetType,
  DashboardWidgetOptions,
  ThresholdStep,
  DashboardWidgetOutput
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
  decimals: number;
  setDecimals: (d: number) => void;
  minBound: string;
  setMinBound: (v: string) => void;
  maxBound: string;
  setMaxBound: (v: string) => void;
  thresholdMode: 'absolute' | 'percentage';
  setThresholdMode: (m: 'absolute' | 'percentage') => void;
  thresholdSteps: ThresholdStep[];
  setThresholdSteps: (steps: ThresholdStep[]) => void;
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

  const effectiveType = type === 'auto' ? detectWidgetType(output || null) : type;

  if (effectiveType === 'stat') {
    return (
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
      />

      {/* ── 2. Chart & axis titles ─────────────────────────── */}
      <TitlesSection
        isOpen={openAccordions.titles}
        onToggle={() => toggleAccordion('titles')}
        type={type}
        title={title}
        setTitle={setTitle}
        options={options}
        setOptions={setOptions}
        themeSwatches={themeSwatches}
      />

      {/* ── 3. Line / Area / Timeseries Options ────────────── */}
      {LINE_TYPES.includes(type) && (
        <LineOptionsSection
          isOpen={openAccordions.lineOptions}
          onToggle={() => toggleAccordion('lineOptions')}
          type={type}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 4. Bar / Column Options ─────────────────────────── */}
      {BAR_TYPES.includes(type) && (
        <BarOptionsSection
          isOpen={openAccordions.barOptions}
          onToggle={() => toggleAccordion('barOptions')}
          type={type}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 5. Pie / Doughnut Options ───────────────────────── */}
      {PIE_TYPES.includes(type) && (
        <PieOptionsSection
          isOpen={openAccordions.pieOptions}
          onToggle={() => toggleAccordion('pieOptions')}
          type={type}
          options={options}
          setOptions={setOptions}
          themeSwatches={themeSwatches}
        />
      )}

      {/* ── 6. Gauge Options ────────────────────────────────── */}
      {type === 'gauge' && (
        <GaugeOptionsSection
          isOpen={openAccordions.gaugeOptions}
          onToggle={() => toggleAccordion('gaugeOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 7. Scatter / XY Options ─────────────────────────── */}
      {['scatter', 'xy'].includes(type) && (
        <ScatterOptionsSection
          isOpen={openAccordions.scatterOptions}
          onToggle={() => toggleAccordion('scatterOptions')}
          options={options}
          setOptions={setOptions}
          availableColumns={availableColumns}
        />
      )}

      {/* ── 8. Heatmap Options ──────────────────────────────── */}
      {type === 'heatmap' && (
        <HeatmapOptionsSection
          isOpen={openAccordions.heatmapOptions}
          onToggle={() => toggleAccordion('heatmapOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 9. Radar Options ────────────────────────────────── */}
      {type === 'radar' && (
        <RadarOptionsSection
          isOpen={openAccordions.radarOptions}
          onToggle={() => toggleAccordion('radarOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 10. Funnel Options ──────────────────────────────── */}
      {type === 'funnel' && (
        <FunnelOptionsSection
          isOpen={openAccordions.funnelOptions}
          onToggle={() => toggleAccordion('funnelOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 11. Treemap Options ─────────────────────────────── */}
      {type === 'treemap' && (
        <TreemapOptionsSection
          isOpen={openAccordions.treemapOptions}
          onToggle={() => toggleAccordion('treemapOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 12. Candlestick Options ─────────────────────────── */}
      {type === 'candlestick' && (
        <CandlestickOptionsSection
          isOpen={openAccordions.candleOptions}
          onToggle={() => toggleAccordion('candleOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 14. Bar Gauge Options ───────────────────────────── */}
      {type === 'bargauge' && (
        <BarGaugeOptionsSection
          isOpen={openAccordions.barGaugeOptions}
          onToggle={() => toggleAccordion('barGaugeOptions')}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 15. Table Options ───────────────────────────────── */}
      {type === 'table' && (
        <TableOptionsSection
          isOpen={openAccordions.tableOptions}
          onToggle={() => toggleAccordion('tableOptions')}
          options={options}
          setOptions={setOptions}
          availableColumns={availableColumns}
        />
      )}

      {/* ── 16. Logs Options ────────────────────────────────── */}
      {type === 'logs' && (
        <LogsOptionsSection
          isOpen={openAccordions.logsOptions}
          onToggle={() => toggleAccordion('logsOptions')}
          options={options}
          setOptions={setOptions}
          availableColumns={availableColumns}
        />
      )}

      {/* ── 17. Series (colors, line style, points, data labels) ─── */}
      {SERIES_COLOR_TYPES.includes(type) && (
        <SeriesSection
          isOpen={openAccordions.series}
          onToggle={() => toggleAccordion('series')}
          type={type}
          options={options}
          setOptions={setOptions}
          seriesColorKeys={seriesColorKeys}
          paletteColors={paletteColors}
          themeSwatches={themeSwatches}
        />
      )}

      {/* ── 18. Legend ──────────────────────────────────────── */}
      {ECHARTS_TYPES.includes(type) && (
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
      {AXIS_TYPES.includes(type) && (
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
      {AXIS_TYPES.includes(type) && type !== 'heatmap' && (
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
          thresholdMode={thresholdMode}
          setThresholdMode={setThresholdMode}
          thresholdSteps={thresholdSteps}
          setThresholdSteps={setThresholdSteps}
          options={options}
          setOptions={setOptions}
        />
      )}

      {/* ── 21. Gridlines & ticks ───────────────────────────── */}
      {AXIS_TYPES.includes(type) && (
        <GridlinesSection
          isOpen={openAccordions.gridlines}
          onToggle={() => toggleAccordion('gridlines')}
          type={type}
          options={options}
          setOptions={setOptions}
        />
      )}
    </div>
  );
}
