// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ConcentricGauge } from './ConcentricGauge';
import { Donut } from './Donut';
import { LineChart } from './LineChart';
import { StackedAreaChart } from './StackedAreaChart';

// Mock KubeChart so we test component rendering and empty states cleanly
vi.mock('./KubeChart', () => ({
  KubeChart: vi.fn(({ option, height, className }) => (
    <div
      data-testid="mock-kube-chart"
      data-height={height}
      className={className}
      data-option={JSON.stringify(option)}
    />
  ))
}));

describe('Chart components', () => {
  afterEach(() => {
    cleanup();
  });

  describe('LineChart', () => {
    it('renders default empty text with 0 points', () => {
      render(<LineChart times={[]} series={[{ name: 'cpu', values: [] }]} />);
      expect(screen.getByText('Collecting data...')).toBeDefined();
      expect(screen.queryByTestId('mock-kube-chart')).toBeNull();
    });

    it('renders custom empty text with 1 point', () => {
      render(
        <LineChart
          times={[1000]}
          series={[{ name: 'cpu', values: [1] }]}
          emptyText="Waiting for data..."
        />
      );
      expect(screen.getByText('Waiting for data...')).toBeDefined();
      expect(screen.queryByTestId('mock-kube-chart')).toBeNull();
    });

    it('renders chart when 2 or more points are provided', () => {
      render(
        <LineChart times={[1000, 2000]} series={[{ name: 'cpu', values: [1, 2] }]} unit="cores" />
      );
      expect(screen.queryByText('Collecting data...')).toBeNull();
      const chart = screen.getByTestId('mock-kube-chart');
      expect(chart).toBeDefined();
    });
  });

  describe('StackedAreaChart', () => {
    it('renders empty text with fewer than 2 points', () => {
      render(<StackedAreaChart times={[1000]} series={[{ name: 'c1', values: [1] }]} />);
      expect(screen.getByText('Collecting data...')).toBeDefined();
      expect(screen.queryByTestId('mock-kube-chart')).toBeNull();
    });

    it('renders chart when 2 or more points are provided', () => {
      render(<StackedAreaChart times={[1000, 2000]} series={[{ name: 'c1', values: [1, 2] }]} />);
      expect(screen.queryByText('Collecting data...')).toBeNull();
      expect(screen.getByTestId('mock-kube-chart')).toBeDefined();
    });
  });

  describe('ConcentricGauge', () => {
    it('renders empty text when rings array is empty', () => {
      render(
        <ConcentricGauge
          title="CPU"
          unit="cores"
          total={10}
          rings={[]}
          emptyText="No metric rings"
        />
      );
      expect(screen.getByText('No metric rings')).toBeDefined();
      expect(screen.queryByTestId('mock-kube-chart')).toBeNull();
    });

    it('renders chart when rings are provided', () => {
      render(
        <ConcentricGauge
          title="CPU"
          unit="cores"
          total={10}
          rings={[{ name: 'usage', value: 4 }]}
        />
      );
      expect(screen.queryByText('Collecting data...')).toBeNull();
      expect(screen.getByTestId('mock-kube-chart')).toBeDefined();
    });
  });

  describe('Donut', () => {
    it('renders empty text when slices array is empty', () => {
      render(<Donut slices={[]} emptyText="No status data" />);
      expect(screen.getByText('No status data')).toBeDefined();
      expect(screen.queryByTestId('mock-kube-chart')).toBeNull();
    });

    it('renders empty text when all slices have zero value', () => {
      render(
        <Donut
          slices={[
            { name: 'Running', value: 0 },
            { name: 'Failed', value: 0 }
          ]}
        />
      );
      expect(screen.getByText('Collecting data...')).toBeDefined();
      expect(screen.queryByTestId('mock-kube-chart')).toBeNull();
    });

    it('renders chart when non-zero slices exist', () => {
      render(
        <Donut
          slices={[
            { name: 'Running', value: 3 },
            { name: 'Failed', value: 0 }
          ]}
        />
      );
      expect(screen.queryByText('Collecting data...')).toBeNull();
      expect(screen.getByTestId('mock-kube-chart')).toBeDefined();
    });

    it('honours showLegend=false', () => {
      render(<Donut slices={[{ name: 'Running', value: 3 }]} showLegend={false} />);
      const chart = screen.getByTestId('mock-kube-chart');
      const option = JSON.parse(chart.getAttribute('data-option')!);
      expect(option.legend.show).toBe(false);
    });
  });
});
