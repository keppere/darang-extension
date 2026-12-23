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
