// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OverviewHeader, type OverviewHeaderProps } from './OverviewHeader';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: { loadTabs: vi.fn(), saveTabs: vi.fn() }
  },
  invoke: vi.fn()
}));

afterEach(cleanup);

function props(over: Partial<OverviewHeaderProps> = {}): OverviewHeaderProps {
  return {
    clusterName: 'Cluster A',
    serverInfo: 'https://127.0.0.1:6443',
    nodeFilter: 'all',
    onNodeFilterChange: vi.fn(),
    allNodeNames: [],
    timeRange: '1h',
    onTimeRangeChange: vi.fn(),
    refreshInterval: '30s',
    onRefreshIntervalChange: vi.fn(),
    loading: false,
    onRefresh: vi.fn(),
    lastUpdated: null,
    metricsAvailable: true,
    ...over
  };
}

describe('OverviewHeader', () => {
  it('keeps refresh and the two time settings out of the header, in one menu', () => {
    render(<OverviewHeader {...props()} />);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(screen.queryByLabelText('History range')).toBeNull();
    expect(screen.queryByLabelText('Refresh interval')).toBeNull();
    expect(screen.getByLabelText('Node filter')).toBeDefined();
    expect(screen.getByRole('button', { name: 'More options' })).toBeDefined();
  });

  it('refreshes and shows each setting with its current value from the menu', async () => {
    const p = props();
    render(<OverviewHeader {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));

    expect(await screen.findByText('History: Last 1 hour')).toBeDefined();
    expect(screen.getByText('Auto-refresh: 30 s')).toBeDefined();

    fireEvent.click(screen.getByText('Refresh now'));
    expect(p.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('shows Metrics settings… item in the menu and calls onOpenMetricsSettings when clicked', async () => {
    const onOpenMetricsSettings = vi.fn();
    const p = props({ onOpenMetricsSettings });
    render(<OverviewHeader {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));

    const item = await screen.findByText('Metrics settings…');
    expect(item).toBeDefined();

    fireEvent.click(item);
    expect(onOpenMetricsSettings).toHaveBeenCalledTimes(1);
  });
});
