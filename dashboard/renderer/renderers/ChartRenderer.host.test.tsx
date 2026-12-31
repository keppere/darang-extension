// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { DashboardWidget } from '@shared/types/query.types';
import { ChartRenderer } from './ChartRenderer';

const { mockInstances, mockInit } = vi.hoisted(() => {
  const instances: Array<{
    setOption: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }> = [];

  const init = vi.fn(() => {
    const instance = {
      setOption: vi.fn(),
      resize: vi.fn(),
      dispose: vi.fn()
    };
    instances.push(instance);
    return instance;
  });

  return { mockInstances: instances, mockInit: init };
});

vi.mock('echarts', () => ({
  init: mockInit
}));

function makeChartWidget(): DashboardWidget {
  return {
    id: 'w-chart-1',
    title: 'Sales Trend',
    type: 'line',
    sql: 'SELECT day, total FROM sales',
    x: 0,
    y: 0,
    w: 6,
    h: 4,
    xAxisColumn: 'day',
    yAxisColumns: ['total'],
    output: {
      fields: [
        { name: 'day', type: 'TEXT', nullable: false },
        { name: 'total', type: 'INT', nullable: false }
      ],
      rows: [
        { day: 'Mon', total: 10 },
        { day: 'Tue', total: 25 }
      ],
      totalRows: 2,
      executionTimeMs: 4
    }
  };
}

describe('ChartRenderer StrictMode lifecycle', () => {
  beforeEach(() => {
    mockInstances.length = 0;
    mockInit.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('initializes one live instance under StrictMode and disposes all instances on unmount', async () => {
    const { unmount } = render(
      <StrictMode>
        <ChartRenderer widget={makeChartWidget()} theme="dark" />
      </StrictMode>
    );

    await waitFor(() => {
      expect(mockInit).toHaveBeenCalled();
      const liveInstances = mockInstances.filter(inst => inst.dispose.mock.calls.length === 0);
      expect(liveInstances).toHaveLength(1);
      expect(liveInstances[0].setOption).toHaveBeenCalled();
    });

    const totalInits = mockInit.mock.calls.length;
    const disposesBeforeUnmount = mockInstances.reduce(
      (sum, inst) => sum + inst.dispose.mock.calls.length,
      0
    );
    expect(totalInits - disposesBeforeUnmount).toBe(1);

    unmount();

    const disposesAfterUnmount = mockInstances.reduce(
      (sum, inst) => sum + inst.dispose.mock.calls.length,
      0
    );
    expect(disposesAfterUnmount).toBe(totalInits);
  });

  it('does not initialize echarts if unmounted before the dynamic import resolves', async () => {
    const { unmount } = render(
      <StrictMode>
        <ChartRenderer widget={makeChartWidget()} theme="dark" />
      </StrictMode>
    );

    unmount();

    await new Promise<void>(resolve => {
      setTimeout(resolve, 0);
    });

    expect(mockInit).not.toHaveBeenCalled();
  });
});

describe('ChartRenderer options', () => {
  beforeEach(() => {
    mockInstances.length = 0;
    mockInit.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  async function renderedOption(widget: DashboardWidget): Promise<Record<string, unknown>> {
    render(<ChartRenderer widget={widget} theme="dark" />);
    await waitFor(() => expect(mockInstances[0]?.setOption).toHaveBeenCalled());
    const calls = mockInstances[0].setOption.mock.calls;
    return calls[calls.length - 1][0] as Record<string, unknown>;
  }

  const fields = (...names: string[]) =>
    names.map(name => ({ name, type: 'TEXT', nullable: true }));

  it('shows the hovered item on charts without a category axis', async () => {
    const option = await renderedOption({
      ...makeChartWidget(),
      type: 'funnel',
      labelColumn: 'day',
      valueColumn: 'total'
    });
    expect((option.tooltip as { trigger: string }).trigger).toBe('item');
  });

  it('plots an empty cell as a gap, not a zero', async () => {
    const widget = makeChartWidget();
    widget.output = {
      ...widget.output!,
      rows: [
        { day: 'Mon', total: 10 },
        { day: 'Tue', total: null },
        { day: 'Wed', total: 30 }
      ]
    };
    const option = await renderedOption(widget);
    const series = option.series as { data: unknown[] }[];
    expect(series[0].data).toEqual([10, null, 30]);
  });

  it('draws the threshold steps as lines when asked', async () => {
    const option = await renderedOption({
      ...makeChartWidget(),
      options: { thresholdsStyle: 'dashed' },
      fieldConfig: {
        defaults: {
          thresholds: {
            mode: 'absolute',
            steps: [
              { value: null, color: '#00ff00' },
              { value: 20, color: '#ff0000' }
            ]
          }
        }
      }
    });
    const series = option.series as {
      markLine?: { data: Record<string, unknown>[] };
    }[];
    expect(series[0].markLine?.data).toEqual([
      {
        yAxis: 20,
        lineStyle: { color: '#ff0000', type: 'dashed', width: 1.5 }
      }
    ]);
  });

  it('draws a state timeline as regions on a time axis, one lane per column', async () => {
    const option = await renderedOption({
      ...makeChartWidget(),
      type: 'statetimeline',
      xAxisColumn: 't',
      yAxisColumns: ['api', 'db'],
      output: {
        fields: fields('t', 'api', 'db'),
        rows: [
          { t: '2026-01-01T00:00:00Z', api: 'up', db: 'up' },
          { t: '2026-01-01T00:05:00Z', api: 'down', db: 'up' }
        ],
        executionTimeMs: 1
      }
    });
    expect((option.xAxis as { type: string }).type).toBe('time');
    expect((option.yAxis as { data: string[] }).data).toEqual(['api', 'db']);
    const [states, ...legend] = option.series as {
      type: string;
      data: unknown[];
      name: string;
    }[];
    expect(states.type).toBe('custom');
    // db stays up the whole time, so its two rows are one region.
    expect(states.data).toHaveLength(3);
    expect(legend.map(s => s.name)).toEqual(['up', 'down']);
  });

  it('draws a status history as a grid of cells', async () => {
    const option = await renderedOption({
      ...makeChartWidget(),
      type: 'statushistory',
      xAxisColumn: 't',
      yAxisColumns: ['api'],
      output: {
        fields: fields('t', 'api'),
        rows: [
          { t: 'Mon', api: 'ok' },
          { t: 'Tue', api: 'ok' }
        ],
        executionTimeMs: 1
      }
    });
    expect((option.xAxis as { data: string[] }).data).toEqual(['Mon', 'Tue']);
    expect((option.series as { data: unknown[] }[])[0].data).toHaveLength(2);
  });

  it('adds volume bars under a candlestick when asked', async () => {
    const option = await renderedOption({
      ...makeChartWidget(),
      type: 'candlestick',
      xAxisColumn: 'day',
      options: { candleShowVolume: true },
      output: {
        fields: fields('day', 'o', 'h', 'l', 'c', 'vol'),
        rows: [{ day: 'Mon', o: 1, h: 4, l: 0.5, c: 3, vol: 1000 }],
        executionTimeMs: 1
      }
    });
    const series = option.series as { type: string; data: unknown[] }[];
    expect(series.map(s => s.type)).toEqual(['candlestick', 'bar']);
    expect(series[0].data).toEqual([[1, 3, 0.5, 4]]);
    expect((option.grid as unknown[]).length).toBe(2);
  });
});

describe('ChartRenderer legend', () => {
  beforeEach(() => {
    mockInstances.length = 0;
  });
  afterEach(() => {
    cleanup();
  });

  async function legendOf(options: DashboardWidget['options']) {
    render(<ChartRenderer widget={{ ...makeChartWidget(), options }} theme="dark" />);
    await waitFor(() => expect(mockInstances.at(-1)?.setOption).toHaveBeenCalled());
    return mockInstances.at(-1)!.setOption.mock.calls.at(-1)![0].legend;
  }

  it('is hidden by the key that the assistant writes', async () => {
    expect(await legendOf({ showLegend: false })).toMatchObject({ show: false });
  });

  it('follows the panel where both keys are stored', async () => {
    const legend = await legendOf({
      showLegend: false,
      legend: { show: true }
    } as DashboardWidget['options']);
    expect(legend).toMatchObject({ show: true });
  });
});
