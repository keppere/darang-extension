// @vitest-environment happy-dom
import { vi, describe, it, expect, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

vi.mock('@host/renderer/sqlEditor', () => ({
  SqlEditor: (props: { language?: string; placeholder?: string }) => (
    <div
      data-testid="sql-editor"
      data-language={props.language}
      data-placeholder={props.placeholder}
    />
  )
}));

vi.mock('../renderers', () => ({
  ChartRenderer: () => <div data-testid="chart-renderer" />
}));

import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { DashboardWidget } from '@shared/types/query.types';
import { TimeRangeOption, RefreshOption, MaxRowsOption } from './index';
import { WidgetConfigDrawer } from '../WidgetConfigDrawer';
import {
  TIME_RANGE_OPTIONS,
  REFRESH_INTERVAL_OPTIONS
} from '@ext/dashboard/renderer/dashboardOptions';

afterEach(() => {
  cleanup();
});

describe('TimeRangeOption', () => {
  it("shows Dashboard default (...) option first and selects '' when widget has no value", () => {
    const setTimeRange = vi.fn();
    render(
      <TimeRangeOption
        timeRange=""
        setTimeRange={setTimeRange}
        timeRangeOptions={TIME_RANGE_OPTIONS}
        dashboardTimeRange="24h"
      />
    );

    // Selected display shows Dashboard default (Last 24 hours)
    expect(screen.getByText('Dashboard default (Last 24 hours)')).toBeDefined();

    // Open dropdown to check option list
    const combobox = screen.getByRole('combobox');
    fireEvent.click(combobox);

    const defaultButton = screen
      .getAllByRole('button')
      .find(b => b.textContent?.includes('Dashboard default (Last 24 hours)'));
    expect(defaultButton).toBeDefined();
  });

  it('uses 1h as default when dashboardTimeRange is absent and falls back to raw key when unknown', () => {
    const setTimeRange = vi.fn();
    const { unmount } = render(
      <TimeRangeOption
        timeRange=""
        setTimeRange={setTimeRange}
        timeRangeOptions={TIME_RANGE_OPTIONS}
      />
    );
    expect(screen.getByText('Dashboard default (Last 1 hour)')).toBeDefined();
    unmount();

    render(
      <TimeRangeOption
        timeRange=""
        setTimeRange={setTimeRange}
        timeRangeOptions={TIME_RANGE_OPTIONS}
        dashboardTimeRange="custom-range-key"
      />
    );
    expect(screen.getByText('Dashboard default (custom-range-key)')).toBeDefined();
  });

  it("picking a value calls the setter with the key and picking the default calls it with ''", () => {
    const setTimeRange = vi.fn();
    const { rerender } = render(
      <TimeRangeOption
        timeRange=""
        setTimeRange={setTimeRange}
        timeRangeOptions={TIME_RANGE_OPTIONS}
        dashboardTimeRange="1h"
      />
    );

    // Click combobox and select 'Last 7 days'
    fireEvent.click(screen.getByRole('combobox'));
    const option7d = screen
      .getAllByRole('button')
      .find(b => b.textContent?.includes('Last 7 days'));
    expect(option7d).toBeDefined();
    fireEvent.click(option7d!);
    expect(setTimeRange).toHaveBeenLastCalledWith('7d');

    // Re-render with timeRange="7d"
    rerender(
      <TimeRangeOption
        timeRange="7d"
        setTimeRange={setTimeRange}
        timeRangeOptions={TIME_RANGE_OPTIONS}
        dashboardTimeRange="1h"
      />
    );

    // Click combobox and select Dashboard default
    fireEvent.click(screen.getByRole('combobox'));
    const defaultOption = screen
      .getAllByRole('button')
      .find(b => b.textContent?.includes('Dashboard default'));
    expect(defaultOption).toBeDefined();
    fireEvent.click(defaultOption!);
    expect(setTimeRange).toHaveBeenLastCalledWith('');
  });

  it('the override hint shows only with a value', () => {
    const setTimeRange = vi.fn();
    const { rerender } = render(
      <TimeRangeOption
        timeRange=""
        setTimeRange={setTimeRange}
        timeRangeOptions={TIME_RANGE_OPTIONS}
      />
    );
    expect(screen.queryByText('This widget uses its own time range.')).toBeNull();

    rerender(
      <TimeRangeOption
        timeRange="24h"
        setTimeRange={setTimeRange}
        timeRangeOptions={TIME_RANGE_OPTIONS}
      />
    );
    expect(screen.getByText('This widget uses its own time range.')).toBeDefined();
  });
});

describe('RefreshOption', () => {
  it("shows Dashboard default (...) option first and selects '' when widget has no value", () => {
    const setRefreshInterval = vi.fn();
    render(
      <RefreshOption
        refreshInterval=""
        setRefreshInterval={setRefreshInterval}
        refreshOptions={REFRESH_INTERVAL_OPTIONS}
        dashboardRefreshInterval="1m"
      />
    );

    expect(screen.getByText('Dashboard default (1 minute)')).toBeDefined();

    fireEvent.click(screen.getByRole('combobox'));
    const defaultButton = screen
      .getAllByRole('button')
      .find(b => b.textContent?.includes('Dashboard default (1 minute)'));
    expect(defaultButton).toBeDefined();
  });

  it('uses off as default when dashboardRefreshInterval is absent', () => {
    const setRefreshInterval = vi.fn();
    render(
      <RefreshOption
        refreshInterval=""
        setRefreshInterval={setRefreshInterval}
        refreshOptions={REFRESH_INTERVAL_OPTIONS}
      />
    );

    expect(screen.getByText('Dashboard default (Off (Disable))')).toBeDefined();
  });

  it("picking a value calls the setter with the key and picking the default calls it with ''", () => {
    const setRefreshInterval = vi.fn();
    const { rerender } = render(
      <RefreshOption
        refreshInterval=""
        setRefreshInterval={setRefreshInterval}
        refreshOptions={REFRESH_INTERVAL_OPTIONS}
        dashboardRefreshInterval="off"
      />
    );

    fireEvent.click(screen.getByRole('combobox'));
    const option5s = screen.getAllByRole('button').find(b => b.textContent?.includes('5 seconds'));
    expect(option5s).toBeDefined();
    fireEvent.click(option5s!);
    expect(setRefreshInterval).toHaveBeenLastCalledWith('5s');

    rerender(
      <RefreshOption
        refreshInterval="5s"
        setRefreshInterval={setRefreshInterval}
        refreshOptions={REFRESH_INTERVAL_OPTIONS}
        dashboardRefreshInterval="off"
      />
    );

    fireEvent.click(screen.getByRole('combobox'));
    const defaultOption = screen
      .getAllByRole('button')
      .find(b => b.textContent?.includes('Dashboard default'));
    expect(defaultOption).toBeDefined();
    fireEvent.click(defaultOption!);
    expect(setRefreshInterval).toHaveBeenLastCalledWith('');
  });
});

describe('MaxRowsOption', () => {
  it('clamps 0 to 1 and 500000 to 100000, keeps 2500, empty gives undefined, non-numeric text is rejected', () => {
    const setMaxRows = vi.fn();
    render(<MaxRowsOption maxRows={undefined} setMaxRows={setMaxRows} />);
    const input = screen.getByLabelText('Max rows') as HTMLInputElement;
    expect(input.placeholder).toBe('10,000 (default)');

    // clamps 0 to 1
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    expect(setMaxRows).toHaveBeenLastCalledWith(1);
    expect(input.value).toBe('1');

    // clamps 500000 to 100000
    fireEvent.change(input, { target: { value: '500000' } });
    fireEvent.blur(input);
    expect(setMaxRows).toHaveBeenLastCalledWith(100000);
    expect(input.value).toBe('100000');

    // keeps 2500
    fireEvent.change(input, { target: { value: '2500' } });
    fireEvent.blur(input);
    expect(setMaxRows).toHaveBeenLastCalledWith(2500);
    expect(input.value).toBe('2500');

    // empty gives undefined
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(setMaxRows).toHaveBeenLastCalledWith(undefined);
    expect(input.value).toBe('');

    // non-numeric text is rejected
    setMaxRows.mockClear();
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.blur(input);
    expect(setMaxRows).not.toHaveBeenCalled();
    expect(input.value).toBe('');
  });
});

describe('WidgetConfigDrawer (getCurrentConfig and dirty state)', () => {
  const baseWidget: DashboardWidget = {
    id: 'w-1',
    title: 'Test Widget',
    type: 'table',
    sql: 'SELECT 1',
    x: 0,
    y: 0,
    w: 6,
    h: 4,
    timeRange: undefined,
    refreshInterval: undefined,
    maxRows: undefined
  };

  it('opening and closing without changes does not call onSave (not dirty)', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <WidgetConfigDrawer
        widget={baseWidget}
        theme="dark"
        startingSource={{}}
        onSave={onSave}
        onClose={onClose}
      />
    );

    // Click Close button in drawer header
    const closeBtn = screen.getByRole('button', { name: /close/i });
    fireEvent.click(closeBtn);

    expect(onClose).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('saving after changing maxRows writes maxRows and undefined for empty timeRange/refreshInterval', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <WidgetConfigDrawer
        widget={baseWidget}
        theme="dark"
        startingSource={{}}
        onSave={onSave}
        onClose={onClose}
        dashboardTimeRange="24h"
        dashboardRefreshInterval="1m"
      />
    );

    const maxRowsInput = screen.getByLabelText('Max rows');
    fireEvent.change(maxRowsInput, { target: { value: '5000' } });
    fireEvent.blur(maxRowsInput);

    const closeBtn = screen.getByRole('button', { name: /close/i });
    fireEvent.click(closeBtn);

    expect(onClose).toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRows: 5000,
        timeRange: undefined,
        refreshInterval: undefined
      })
    );
  });

  it('saving after picking custom timeRange writes timeRange string', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <WidgetConfigDrawer
        widget={baseWidget}
        theme="dark"
        startingSource={{}}
        onSave={onSave}
        onClose={onClose}
      />
    );

    const timeRangeLabel = screen.getByText('Time Range');
    const timeRangeGroup = timeRangeLabel.closest('div');
    const timeCombobox = timeRangeGroup?.querySelector('[role="combobox"]');
    expect(timeCombobox).toBeDefined();

    fireEvent.click(timeCombobox!);
    const option7d = screen
      .getAllByRole('button')
      .find(b => b.textContent?.includes('Last 7 days'));
    fireEvent.click(option7d!);

    const closeBtn = screen.getByRole('button', { name: /close/i });
    fireEvent.click(closeBtn);

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        timeRange: '7d'
      })
    );
  });

  it('hides query language selector for non-Elasticsearch dialect', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <WidgetConfigDrawer
        widget={baseWidget}
        dialect="postgresql"
        theme="dark"
        startingSource={{}}
        onSave={onSave}
        onClose={onClose}
      />
    );

    expect(screen.queryByText('Query language')).toBeNull();
  });

  it('shows query language selector for Elasticsearch and toggling switches language and placeholder without clobbering SQL', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <WidgetConfigDrawer
        widget={baseWidget}
        dialect="elasticsearch"
        theme="dark"
        startingSource={{}}
        onSave={onSave}
        onClose={onClose}
      />
    );

    expect(screen.getByText('Query language')).toBeDefined();

    // Defaults to SQL
    expect(screen.getByText('SQL Target & Visualization Sandbox')).toBeDefined();
    let editor = screen.getByTestId('sql-editor');
    expect(editor.getAttribute('data-language')).toBe('sql');
    expect(editor.getAttribute('data-placeholder')).toBe('SELECT * FROM table LIMIT 100');

    // Switch to ES|QL
    const esqlOption = screen.getByRole('radio', { name: 'ES|QL' });
    fireEvent.click(esqlOption);

    expect(screen.getByText('ES|QL Target & Visualization Sandbox')).toBeDefined();
    editor = screen.getByTestId('sql-editor');
    expect(editor.getAttribute('data-language')).toBe('esql');
    expect(editor.getAttribute('data-placeholder')).toBe('FROM index | LIMIT 100');

    // Close and save
    const closeBtn = screen.getByRole('button', { name: /close/i });
    fireEvent.click(closeBtn);

    expect(onClose).toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        queryMode: 'esql',
        sql: 'SELECT 1' // Not clobbered
      })
    );
  });

  it('an ES|QL widget on a non-Elasticsearch connection is plain SQL again and saves no queryMode', () => {
    const onSave = vi.fn();
    render(
      <WidgetConfigDrawer
        widget={{ ...baseWidget, queryMode: 'esql', title: 'Renamed before save' }}
        dialect="postgresql"
        theme="dark"
        startingSource={{}}
        onSave={onSave}
        onClose={vi.fn()}
      />
    );

    const editor = screen.getByTestId('sql-editor');
    expect(editor.getAttribute('data-language')).toBe('sql');
    expect(editor.getAttribute('data-placeholder')).toBe('SELECT * FROM table LIMIT 100');
    expect(screen.getByText('SQL Target & Visualization Sandbox')).toBeDefined();

    fireEvent.change(screen.getByLabelText('Max rows'), { target: { value: '300' } });
    fireEvent.blur(screen.getByLabelText('Max rows'));
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ queryMode: undefined }));
  });
});
