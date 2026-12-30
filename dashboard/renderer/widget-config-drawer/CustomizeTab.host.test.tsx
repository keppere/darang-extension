// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

import { render, screen, cleanup } from '@testing-library/react';
import type {
  DashboardWidgetType,
  DashboardWidgetOptions,
  DashboardWidgetOutput
} from '@shared/types/query.types';
import { CustomizeTab } from './CustomizeTab';
import {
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
  GridlinesSection,
  ThresholdsSection,
  ValueMappingsSection,
  TimelineOptionsSection
} from './customize';

const mockSwatches = [
  { value: '#00ffff', label: 'Accent' },
  { value: '#00ff00', label: 'Success' },
  { value: '#ff0000', label: 'Error' }
];

const defaultOptions: DashboardWidgetOptions = {
  smooth: true,
  showLegend: true,
  colorPalette: 'default'
};

afterEach(() => {
  cleanup();
});

function renderCustomizeTab(type: DashboardWidgetType, output?: DashboardWidgetOutput) {
  const openAll: Record<string, boolean> = {
    chartStyle: true,
    titles: true,
    lineOptions: true,
    barOptions: true,
    pieOptions: true,
    gaugeOptions: true,
    scatterOptions: true,
    heatmapOptions: true,
    radarOptions: true,
    funnelOptions: true,
    treemapOptions: true,
    candleOptions: true,
    barGaugeOptions: true,
    tableOptions: true,
    logsOptions: true,
    series: true,
    legend: true,
    hAxis: true,
    vAxis: true,
    gridlines: true,
    timelineOptions: true,
    standardOptions: true,
    thresholds: true,
    valueMappings: true
  };

  return render(
    <CustomizeTab
      type={type}
      output={output}
      title="Test Widget"
      setTitle={vi.fn()}
      options={defaultOptions}
      setOptions={vi.fn()}
      openAccordions={openAll}
      toggleAccordion={vi.fn()}
      unit="none"
      setUnit={vi.fn()}
      decimals={2}
      setDecimals={vi.fn()}
      minBound=""
      setMinBound={vi.fn()}
      maxBound=""
      setMaxBound={vi.fn()}
      thresholdMode="absolute"
      setThresholdMode={vi.fn()}
      thresholdSteps={[]}
      setThresholdSteps={vi.fn()}
      mappings={[]}
      setMappings={vi.fn()}
      legendShow={true}
      setLegendShow={vi.fn()}
      legendMode="list"
      setLegendMode={vi.fn()}
      legendPlacement="bottom"
      setLegendPlacement={vi.fn()}
      legendCalcs={['last']}
      setLegendCalcs={vi.fn()}
      xAxisColumn="time"
      setXAxisColumn={vi.fn()}
      availableColumns={['time', 'val', 'cat']}
      unitOptions={[{ value: 'none', label: 'None' }]}
      colorPalettes={[{ value: 'default', label: 'Default' }]}
      seriesColorKeys={['val']}
    />
  );
}

describe('CustomizeTab - section titles gating per widget type', () => {
  function getRenderedSectionTitles(container: HTMLElement): string[] {
    const spans = Array.from(container.querySelectorAll('button > span.tracking-wider'));
    return spans.map(s => s.textContent?.trim() || '').filter(Boolean);
  }

  it('offers a stat its calculation', () => {
    renderCustomizeTab('stat');
    expect(screen.getByText('Calculation')).toBeTruthy();
    expect(screen.getByText('Last (default)')).toBeTruthy();
  });

  it('offers a text widget nothing that only a chart has', () => {
    renderCustomizeTab('text');
    expect(screen.queryByText('Color Palette')).toBeNull();
    expect(screen.queryByText('Compare mode (crosshair)')).toBeNull();
    expect(screen.queryByText('Chart & axis titles')).toBeNull();
    expect(screen.getByText('Title')).toBeTruthy();
  });

  it('renders correct sections for line-type widgets', () => {
    const { container } = renderCustomizeTab('line');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Line & area',
      'Thresholds',
      'Series',
      'Legend',
      'Horizontal axis',
      'Vertical axis',
      'Gridlines'
    ]);
  });

  it('renders correct sections for bar-type widgets', () => {
    const { container } = renderCustomizeTab('bar');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Bar options',
      'Thresholds',
      'Series',
      'Legend',
      'Horizontal axis',
      'Vertical axis',
      'Gridlines'
    ]);
  });

  it('renders correct sections for histogram widgets (no Series section)', () => {
    const { container } = renderCustomizeTab('histogram');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Bar options',
      'Legend',
      'Horizontal axis',
      'Vertical axis',
      'Gridlines'
    ]);
  });

  it('renders correct sections for pie widgets', () => {
    const { container } = renderCustomizeTab('pie');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Pie & doughnut',
      'Standard options',
      'Series',
      'Legend'
    ]);
  });

  it('renders correct sections for gauge widgets', () => {
    const { container } = renderCustomizeTab('gauge');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Gauge',
      'Standard options',
      'Thresholds'
    ]);
  });

  it('renders correct sections for bargauge widgets', () => {
    const { container } = renderCustomizeTab('bargauge');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Bar gauge',
      'Standard options',
      'Thresholds',
      'Value mappings'
    ]);
  });

  it('renders correct sections for heatmap widgets (no vertical axis)', () => {
    const { container } = renderCustomizeTab('heatmap');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Heatmap',
      'Standard options',
      'Legend',
      'Horizontal axis',
      'Gridlines'
    ]);
  });

  it('renders correct sections for table widgets', () => {
    const { container } = renderCustomizeTab('table');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Table',
      'Value mappings'
    ]);
  });

  it('renders correct sections for logs widgets', () => {
    const { container } = renderCustomizeTab('logs');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Logs'
    ]);
  });

  it('renders stat card customizer for stat widgets', () => {
    const { container } = renderCustomizeTab('stat');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Key value',
      'Color mode',
      'Delta indicator',
      'Sparkline',
      'Value mappings'
    ]);
  });

  it.each([
    ['statetimeline', 'State timeline'],
    ['statushistory', 'Status history']
  ] as const)('renders correct sections for %s widgets', (type, title) => {
    const { container } = renderCustomizeTab(type);
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      title,
      'Standard options',
      'Thresholds',
      'Value mappings',
      'Legend'
    ]);
  });

  it('renders correct sections for candlestick widgets', () => {
    const { container } = renderCustomizeTab('candlestick');
    expect(getRenderedSectionTitles(container)).toEqual([
      'Chart style',
      'Chart & axis titles',
      'Candlestick',
      'Standard options',
      'Legend'
    ]);
  });

  it('customizes an auto-detected widget as the chart it draws', () => {
    const { container } = renderCustomizeTab('auto', {
      fields: [
        { name: 'cat', type: 'TEXT', nullable: false },
        { name: 'val', type: 'INT', nullable: false }
      ],
      rows: [
        { cat: 'a', val: 1 },
        { cat: 'b', val: 2 },
        { cat: 'c', val: 3 }
      ],
      executionTimeMs: 1
    });
    const titles = getRenderedSectionTitles(container);
    expect(titles.length).toBeGreaterThan(2);
    expect(titles.slice(0, 2)).toEqual(['Chart style', 'Chart & axis titles']);
  });
});

describe('Extracted customize accordion sections structural tests', () => {
  it('ChartStyleSection renders style controls', () => {
    render(
      <ChartStyleSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
        themeSwatches={mockSwatches}
        colorPalettes={[{ value: 'default', label: 'Default' }]}
        isChart
      />
    );
    expect(screen.getByText('Chart style')).toBeDefined();
    expect(screen.getByText('Background')).toBeDefined();
    expect(screen.getByText('Font')).toBeDefined();
    expect(screen.getByText('Color Palette')).toBeDefined();
    expect(screen.getByText('Reset style')).toBeDefined();
  });

  it('TitlesSection renders titles controls', () => {
    render(
      <TitlesSection
        isOpen={true}
        onToggle={vi.fn()}
        type="line"
        title="Revenue"
        setTitle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
        themeSwatches={mockSwatches}
      />
    );
    expect(screen.getByText('Chart & axis titles')).toBeDefined();
    expect(screen.getByText('Widget Title')).toBeDefined();
    expect(screen.getByText('Horizontal axis title')).toBeDefined();
    expect(screen.getByText('Vertical axis title')).toBeDefined();
  });

  it('LineOptionsSection renders line controls', () => {
    render(
      <LineOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        type="line"
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Line & area')).toBeDefined();
    expect(screen.getByText('Smooth curves')).toBeDefined();
    expect(screen.getByText('Connect null values')).toBeDefined();
    expect(screen.getByText('Area fill')).toBeDefined();
    expect(screen.getByText('Stack series')).toBeDefined();
  });

  it('BarOptionsSection renders bar controls', () => {
    render(
      <BarOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        type="bar"
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Bar options')).toBeDefined();
    expect(screen.getByText('Bar width')).toBeDefined();
    expect(screen.getByText('Stack series')).toBeDefined();
  });

  it('PieOptionsSection renders pie controls', () => {
    render(
      <PieOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        type="pie"
        options={defaultOptions}
        setOptions={vi.fn()}
        themeSwatches={mockSwatches}
      />
    );
    expect(screen.getByText('Pie & doughnut')).toBeDefined();
    expect(screen.getByText('Donut cutout')).toBeDefined();
    expect(screen.getByText('Always show slice labels')).toBeDefined();
  });

  it('GaugeOptionsSection renders gauge controls', () => {
    render(
      <GaugeOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Gauge')).toBeDefined();
    expect(screen.getByText('Min value')).toBeDefined();
    expect(screen.getByText('Max value')).toBeDefined();
    expect(screen.getByText('Gauge style')).toBeDefined();
  });

  it('ScatterOptionsSection renders scatter controls', () => {
    render(
      <ScatterOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
        availableColumns={['x', 'y']}
      />
    );
    expect(screen.getByText('Scatter options')).toBeDefined();
    expect(screen.getByText('Point size (px)')).toBeDefined();
    expect(screen.getByText('Bubble size column')).toBeDefined();
  });

  it('HeatmapOptionsSection renders heatmap controls', () => {
    render(
      <HeatmapOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Heatmap')).toBeDefined();
    expect(screen.getByText('Color scheme')).toBeDefined();
    expect(screen.getByText('Min value override')).toBeDefined();
  });

  it('RadarOptionsSection renders radar controls', () => {
    render(
      <RadarOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Radar')).toBeDefined();
    expect(screen.getByText('Web shape')).toBeDefined();
    expect(screen.getByText('Fill opacity (0 – 1)')).toBeDefined();
  });

  it('FunnelOptionsSection renders funnel controls', () => {
    render(
      <FunnelOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Funnel')).toBeDefined();
    expect(screen.getByText('Sort order')).toBeDefined();
    expect(screen.getByText('Label position')).toBeDefined();
  });

  it('TreemapOptionsSection renders treemap controls', () => {
    render(
      <TreemapOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Treemap')).toBeDefined();
    expect(screen.getByText('Show node labels')).toBeDefined();
    expect(screen.getByText('Min visible area (px²)')).toBeDefined();
  });

  it('CandlestickOptionsSection renders candlestick controls', () => {
    render(
      <CandlestickOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Candlestick')).toBeDefined();
    expect(screen.getByText('Show volume under the candles')).toBeDefined();
    expect(screen.getByText('Bull (up) color')).toBeDefined();
    expect(screen.getByText('Bear (down) color')).toBeDefined();
  });

  it('BarGaugeOptionsSection renders bar gauge controls', () => {
    render(
      <BarGaugeOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Bar gauge')).toBeDefined();
    expect(screen.getByText('Orientation')).toBeDefined();
    expect(screen.getByText('Display mode')).toBeDefined();
  });

  it('TableOptionsSection renders table controls', () => {
    render(
      <TableOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
        availableColumns={['col1']}
      />
    );
    expect(screen.getByText('Table')).toBeDefined();
    expect(screen.getByText('Striped alternate rows')).toBeDefined();
    expect(screen.getByText('Color highlight column')).toBeDefined();
  });

  it('LogsOptionsSection renders logs controls', () => {
    render(
      <LogsOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
        availableColumns={['col1']}
      />
    );
    expect(screen.getByText('Logs')).toBeDefined();
    expect(screen.getByText('Level column')).toBeDefined();
    expect(screen.getByText('Timestamp column')).toBeDefined();
  });

  it('SeriesSection renders series controls', () => {
    render(
      <SeriesSection
        isOpen={true}
        onToggle={vi.fn()}
        type="line"
        options={defaultOptions}
        setOptions={vi.fn()}
        seriesColorKeys={['revenue']}
        paletteColors={['#ff0000']}
        themeSwatches={mockSwatches}
      />
    );
    expect(screen.getByText('Series')).toBeDefined();
    expect(screen.getByText('Colors')).toBeDefined();
    expect(screen.getByText('Show data points')).toBeDefined();
  });

  it('LegendSection renders legend controls', () => {
    render(
      <LegendSection
        isOpen={true}
        onToggle={vi.fn()}
        legendShow={true}
        setLegendShow={vi.fn()}
        legendPlacement="bottom"
        setLegendPlacement={vi.fn()}
        legendMode="list"
        setLegendMode={vi.fn()}
        legendCalcs={['last']}
        setLegendCalcs={vi.fn()}
      />
    );
    expect(screen.getByText('Legend')).toBeDefined();
    expect(screen.getByText('Show legend')).toBeDefined();
    expect(screen.getByText('Position')).toBeDefined();
    expect(screen.getByText('Display mode')).toBeDefined();
  });

  it('HorizontalAxisSection renders horizontal axis controls', () => {
    render(
      <HorizontalAxisSection
        isOpen={true}
        onToggle={vi.fn()}
        xAxisColumn="time"
        setXAxisColumn={vi.fn()}
        availableColumns={['time', 'val']}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Horizontal axis')).toBeDefined();
    expect(screen.getByText('X-axis column')).toBeDefined();
    expect(screen.getByText('Label rotation')).toBeDefined();
  });

  it('VerticalAxisSection renders vertical axis controls', () => {
    render(
      <VerticalAxisSection
        isOpen={true}
        onToggle={vi.fn()}
        unit="none"
        setUnit={vi.fn()}
        unitOptions={[{ value: 'none', label: 'None' }]}
        decimals={2}
        setDecimals={vi.fn()}
        minBound=""
        setMinBound={vi.fn()}
        maxBound=""
        setMaxBound={vi.fn()}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Vertical axis')).toBeDefined();
    expect(screen.getByText('Unit formatter')).toBeDefined();
    expect(screen.getByText('Logarithmic scale')).toBeDefined();
    expect(screen.getByText('Reverse axis direction')).toBeDefined();
  });

  it('GridlinesSection renders gridlines controls', () => {
    render(
      <GridlinesSection
        isOpen={true}
        onToggle={vi.fn()}
        type="line"
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Gridlines')).toBeDefined();
    expect(screen.getByText('Show gridlines')).toBeDefined();
    expect(screen.getByText('Major gridline count')).toBeDefined();
  });

  it('ThresholdsSection adds a step above the highest and offers the display on axis charts', () => {
    const setSteps = vi.fn();
    render(
      <ThresholdsSection
        isOpen={true}
        onToggle={vi.fn()}
        thresholdMode="absolute"
        setThresholdMode={vi.fn()}
        thresholdSteps={[
          { value: 80, color: 'red' },
          { value: null, color: 'green' }
        ]}
        setThresholdSteps={setSteps}
        offersDisplay={true}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Show thresholds')).toBeDefined();
    screen.getByText('Add threshold').click();
    const steps = setSteps.mock.calls[0][0] as { value: number | null }[];
    expect(steps.map(st => st.value)).toEqual([null, 80, 90]);
  });

  it('ThresholdsSection removes a step', () => {
    const setSteps = vi.fn();
    render(
      <ThresholdsSection
        isOpen={true}
        onToggle={vi.fn()}
        thresholdMode="absolute"
        setThresholdMode={vi.fn()}
        thresholdSteps={[
          { value: null, color: 'green' },
          { value: 80, color: 'red' }
        ]}
        setThresholdSteps={setSteps}
        offersDisplay={false}
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.queryByText('Show thresholds')).toBeNull();
    screen.getByLabelText('Remove step').click();
    expect(setSteps).toHaveBeenCalledWith([{ value: null, color: 'green' }]);
  });

  it('ValueMappingsSection adds a mapping', () => {
    const setMappings = vi.fn();
    render(
      <ValueMappingsSection
        isOpen={true}
        onToggle={vi.fn()}
        mappings={[{ type: 'value', value: '0', text: 'Down' }]}
        setMappings={setMappings}
      />
    );
    expect(screen.getByText('Value mappings (1)')).toBeDefined();
    expect(screen.getAllByTestId('value-mapping-row')).toHaveLength(1);
    screen.getByText('Add value mapping').click();
    expect(setMappings).toHaveBeenCalledWith([
      { type: 'value', value: '0', text: 'Down' },
      { type: 'value', value: '' }
    ]);
  });

  it('TimelineOptionsSection offers merging on a state timeline and column width on a status history', () => {
    const { unmount } = render(
      <TimelineOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        type="statetimeline"
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Merge equal consecutive values')).toBeDefined();
    expect(screen.queryByText('Column width (%)')).toBeNull();
    unmount();
    render(
      <TimelineOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        type="statushistory"
        options={defaultOptions}
        setOptions={vi.fn()}
      />
    );
    expect(screen.getByText('Column width (%)')).toBeDefined();
    expect(screen.queryByText('Merge equal consecutive values')).toBeNull();
  });
});
