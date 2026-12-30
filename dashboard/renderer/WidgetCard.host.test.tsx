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
  ChartRenderer: () => <div data-testid="chart-renderer" />
}));

vi.mock('./utils/widgetExport', async importOriginal => {
  const actual = await importOriginal<typeof WidgetExport>();
  return {
    ...actual,
    exportWidgetData: vi.fn().mockResolvedValue(undefined)
  };
});

import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type * as WidgetExport from './utils/widgetExport';
import type { DashboardWidget } from '@shared/types/query.types';
import { WidgetCard } from './WidgetCard';
import { exportWidgetData } from './utils/widgetExport';

describe('WidgetCard export menu', () => {
  const baseWidget: DashboardWidget = {
    id: 'w-1',
    title: 'Metrics Chart',
    type: 'line',
    sql: 'SELECT 1',
    x: 0,
    y: 0,
    w: 6,
    h: 4
  };

  const defaultProps = {
    tabId: 'tab-1',
    isEditMode: false,
    theme: 'dark' as const,
    rowHeight: 100,
    layout: null,
    dragOffset: null,
    onDragStart: vi.fn(),
    onResizeStart: vi.fn(),
    onKeyDown: vi.fn(),
    onConfigure: vi.fn(),
    onFullscreen: vi.fn(),
    executeWidgetQuery: vi.fn().mockResolvedValue(undefined)
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders "Export data" option in widget options menu', () => {
    render(<WidgetCard {...defaultProps} widget={baseWidget} />);
    const optionsBtn = screen.getByTitle('Widget options');
    fireEvent.click(optionsBtn);

    expect(screen.getByText('Export data')).toBeDefined();
    expect(screen.getByText('Refresh')).toBeDefined();
    expect(screen.getByText('View full screen')).toBeDefined();
  });

  it('disables "Export data" trigger with tooltip when output is empty', () => {
    render(<WidgetCard {...defaultProps} widget={baseWidget} />);
    const optionsBtn = screen.getByTitle('Widget options');
    fireEvent.click(optionsBtn);

    const exportTrigger = screen.getByText('Export data').closest('[title]');
    expect(exportTrigger).toBeDefined();
    expect(exportTrigger?.getAttribute('title')).toBe('No data to export');
    expect(exportTrigger?.getAttribute('data-disabled')).toBeDefined();
  });

  it('disables "Export data" trigger with tooltip when widget is running', () => {
    const runningWidget: DashboardWidget = {
      ...baseWidget,
      isRunning: true,
      output: {
        fields: [{ name: 'val', type: 'INT', nullable: true }],
        rows: [{ val: 100 }],
        totalRows: 1,
        executionTimeMs: 10
      }
    };

    render(<WidgetCard {...defaultProps} widget={runningWidget} />);
    const optionsBtn = screen.getByTitle('Widget options');
    fireEvent.click(optionsBtn);

    const exportTrigger = screen.getByText('Export data').closest('[title]');
    expect(exportTrigger?.getAttribute('title')).toBe('Cannot export while query is running');
    expect(exportTrigger?.getAttribute('data-disabled')).toBeDefined();
  });

  it('enables "Export data" trigger with tooltip when output has rows', () => {
    const populatedWidget: DashboardWidget = {
      ...baseWidget,
      isRunning: false,
      output: {
        fields: [{ name: 'val', type: 'INT', nullable: true }],
        rows: [{ val: 100 }],
        totalRows: 1,
        executionTimeMs: 10
      }
    };

    render(<WidgetCard {...defaultProps} widget={populatedWidget} />);
    const optionsBtn = screen.getByTitle('Widget options');
    fireEvent.click(optionsBtn);

    const exportTrigger = screen.getByText('Export data').closest('[title]');
    expect(exportTrigger?.getAttribute('title')).toBe('Export data');
    expect(exportTrigger?.hasAttribute('data-disabled')).toBe(false);
  });

  it('calls exportWidgetData with csv when CSV is clicked', () => {
    const populatedWidget: DashboardWidget = {
      ...baseWidget,
      isRunning: false,
      output: {
        fields: [{ name: 'val', type: 'INT', nullable: true }],
        rows: [{ val: 100 }],
        totalRows: 1,
        executionTimeMs: 10
      }
    };

    render(<WidgetCard {...defaultProps} widget={populatedWidget} />);
    fireEvent.click(screen.getByTitle('Widget options'));
    fireEvent.click(screen.getByText('Export data'));

    const csvItem = screen.getByText('CSV');
    fireEvent.click(csvItem);
    expect(exportWidgetData).toHaveBeenCalledWith(populatedWidget, 'csv');
  });

  it('calls exportWidgetData with json when JSON is clicked', () => {
    const populatedWidget: DashboardWidget = {
      ...baseWidget,
      isRunning: false,
      output: {
        fields: [{ name: 'val', type: 'INT', nullable: true }],
        rows: [{ val: 100 }],
        totalRows: 1,
        executionTimeMs: 10
      }
    };

    render(<WidgetCard {...defaultProps} widget={populatedWidget} />);
    fireEvent.click(screen.getByTitle('Widget options'));
    fireEvent.click(screen.getByText('Export data'));

    const jsonItem = screen.getByText('JSON');
    fireEvent.click(jsonItem);
    expect(exportWidgetData).toHaveBeenCalledWith(populatedWidget, 'json');
  });

  it('calls exportWidgetData with tsv when Copy as TSV is clicked', () => {
    const populatedWidget: DashboardWidget = {
      ...baseWidget,
      isRunning: false,
      output: {
        fields: [{ name: 'val', type: 'INT', nullable: true }],
        rows: [{ val: 100 }],
        totalRows: 1,
        executionTimeMs: 10
      }
    };

    render(<WidgetCard {...defaultProps} widget={populatedWidget} />);
    fireEvent.click(screen.getByTitle('Widget options'));
    fireEvent.click(screen.getByText('Export data'));

    const tsvItem = screen.getByText('Copy as TSV');
    fireEvent.click(tsvItem);
    expect(exportWidgetData).toHaveBeenCalledWith(populatedWidget, 'tsv');
  });

  it('renders truthful row-cap badge when result is truncated', () => {
    const truncatedWidget: DashboardWidget = {
      ...baseWidget,
      isRunning: false,
      output: {
        fields: [{ name: 'val', type: 'INT', nullable: true }],
        rows: Array.from({ length: 10_000 }, (_, i) => ({ val: i })),
        totalRows: 10_000,
        truncated: true,
        executionTimeMs: 10
      }
    };

    render(<WidgetCard {...defaultProps} widget={truncatedWidget} />);
    const badge = screen.getByText('first 10,000 rows');
    expect(badge.textContent).toBe('first 10,000 rows (more available)');
    expect(badge).toBeDefined();
    expect(badge.getAttribute('title')).toBe(
      'Showing the first 10,000 rows. The database stopped reading at the row limit, so there are more.'
    );
    expect(screen.queryByText(/first .* of/i)).toBeNull();
  });
});
