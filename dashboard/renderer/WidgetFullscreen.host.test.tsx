// @vitest-environment happy-dom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

vi.mock('./ChartRenderer', () => ({
  ChartRenderer: ({
    widget,
    theme,
    isRunning
  }: {
    widget: DashboardWidget;
    theme: string;
    isRunning?: boolean;
  }) => (
    <div
      data-testid="chart-renderer"
      data-theme={theme}
      data-running={String(isRunning)}
      data-widget-id={widget.id}
    />
  )
}));

import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { DashboardWidget } from '@shared/types/query.types';
import { WidgetFullscreen } from './WidgetFullscreen';

describe('WidgetFullscreen', () => {
  const baseWidget: DashboardWidget = {
    id: 'w-1',
    title: 'Sales Overview',
    type: 'line',
    sql: 'SELECT * FROM sales',
    x: 0,
    y: 0,
    w: 6,
    h: 4
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders nothing when widget is undefined', () => {
    const { container } = render(
      <WidgetFullscreen widget={undefined} theme="dark" onClose={vi.fn()} />
    );
    expect(container.innerHTML).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders widget title when set', () => {
    render(<WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} />);
    expect(screen.getByText('Sales Overview')).toBeDefined();
  });

  it('renders fallback title "Untitled Chart" when title is empty', () => {
    render(
      <WidgetFullscreen widget={{ ...baseWidget, title: '' }} theme="dark" onClose={vi.fn()} />
    );
    expect(screen.getByText('Untitled Chart')).toBeDefined();
  });

  it('renders error panel instead of the chart when widget has an error', () => {
    render(
      <WidgetFullscreen
        widget={{ ...baseWidget, error: 'Database connection timed out' }}
        theme="dark"
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('Database connection timed out')).toBeDefined();
    expect(screen.queryByTestId('chart-renderer')).toBeNull();
  });

  it('renders the chart renderer when there is no error', () => {
    const { rerender } = render(
      <WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} />
    );
    const chart = screen.getByTestId('chart-renderer');
    expect(chart).toBeDefined();
    expect(chart.getAttribute('data-theme')).toBe('dark');
    expect(chart.getAttribute('data-running')).toBe('undefined');

    rerender(
      <WidgetFullscreen
        widget={{ ...baseWidget, isRunning: true }}
        theme="dark"
        onClose={vi.fn()}
      />
    );
    expect(chart.getAttribute('data-running')).toBe('true');
  });

  it('does not render refresh button when onRefresh is not provided', () => {
    render(<WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /refresh/i })).toBeNull();
  });

  it('renders refresh button when onRefresh is provided', () => {
    render(
      <WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} onRefresh={vi.fn()} />
    );
    expect(screen.getByRole('button', { name: /refresh/i })).toBeDefined();
  });

  it('disables refresh button while widget.isRunning is true', () => {
    const onRefresh = vi.fn();
    render(
      <WidgetFullscreen
        widget={{ ...baseWidget, isRunning: true }}
        theme="dark"
        onClose={vi.fn()}
        onRefresh={onRefresh}
      />
    );
    const refreshBtn = screen.getByRole('button', { name: /refresh/i });
    expect(refreshBtn).toHaveProperty('disabled', true);
    fireEvent.click(refreshBtn);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('calls onRefresh once when refresh button is clicked', () => {
    const onRefresh = vi.fn();
    render(
      <WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} onRefresh={onRefresh} />
    );
    const refreshBtn = screen.getByRole('button', { name: /refresh/i });
    expect(refreshBtn).toHaveProperty('disabled', false);
    fireEvent.click(refreshBtn);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('renders footer texts for updated timestamp and truncated notice', () => {
    const lastRunAt = new Date('2026-10-15T09:30:00').getTime();
    render(
      <WidgetFullscreen
        widget={{
          ...baseWidget,
          lastRunAt,
          output: {
            rows: Array.from({ length: 10_000 }, () => ({})),
            totalRows: 10_000,
            truncated: true,
            executionTimeMs: 42,
            fields: []
          }
        }}
        theme="dark"
        onClose={vi.fn()}
      />
    );

    const updatedText = `updated ${new Date(lastRunAt).toLocaleTimeString()}`;
    const truncatedText = 'first 10,000 rows (more available)';

    expect(screen.getByText(updatedText)).toBeDefined();
    const truncatedEl = screen.getByText(truncatedText);
    expect(truncatedEl).toBeDefined();
    expect(truncatedEl.getAttribute('title')).toBe(
      'Showing the first 10,000 rows. The database stopped reading at the row limit, so there are more.'
    );
  });

  it('does not render footer when neither lastRunAt nor truncated is present', () => {
    render(<WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} />);
    expect(screen.queryByText(/updated/i)).toBeNull();
    expect(screen.queryByText(/first .* rows/i)).toBeNull();
  });

  it('calls onClose when close button is clicked', () => {
    const onClose = vi.fn();
    render(<WidgetFullscreen widget={baseWidget} theme="dark" onClose={onClose} />);
    const closeBtn = screen.getByRole('button', { name: 'Close dialog' });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('updates when the widget prop changes without copying state', () => {
    const { rerender } = render(
      <WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} />
    );
    expect(screen.getByText('Sales Overview')).toBeDefined();

    rerender(
      <WidgetFullscreen
        widget={{ ...baseWidget, title: 'Updated Title' }}
        theme="dark"
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('Updated Title')).toBeDefined();
  });

  describe('Export data button', () => {
    it('renders export data button in headerRight', () => {
      render(<WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} />);
      const exportBtn = screen.getByRole('button', { name: /export data/i });
      expect(exportBtn).toBeDefined();
    });

    it('disables export button with tooltip when widget has no output rows', () => {
      render(<WidgetFullscreen widget={baseWidget} theme="dark" onClose={vi.fn()} />);
      const exportBtn = screen.getByRole('button', { name: /export data/i });
      expect(exportBtn).toHaveProperty('disabled', true);
      expect(exportBtn.getAttribute('title')).toBe('No data to export');
    });

    it('disables export button with tooltip when widget is running', () => {
      render(
        <WidgetFullscreen
          widget={{
            ...baseWidget,
            isRunning: true,
            output: {
              fields: [{ name: 'id', type: 'INT', nullable: true }],
              rows: [{ id: 1 }],
              totalRows: 1,
              executionTimeMs: 10
            }
          }}
          theme="dark"
          onClose={vi.fn()}
        />
      );
      const exportBtn = screen.getByRole('button', { name: /export data/i });
      expect(exportBtn).toHaveProperty('disabled', true);
      expect(exportBtn.getAttribute('title')).toBe('Cannot export while query is running');
    });

    it('enables export button with tooltip when widget has output data and is not running', () => {
      render(
        <WidgetFullscreen
          widget={{
            ...baseWidget,
            isRunning: false,
            output: {
              fields: [{ name: 'id', type: 'INT', nullable: true }],
              rows: [{ id: 1 }],
              totalRows: 1,
              executionTimeMs: 10
            }
          }}
          theme="dark"
          onClose={vi.fn()}
        />
      );
      const exportBtn = screen.getByRole('button', { name: /export data/i });
      expect(exportBtn).toHaveProperty('disabled', false);
      expect(exportBtn.getAttribute('title')).toBe('Export data');
    });
  });
});
