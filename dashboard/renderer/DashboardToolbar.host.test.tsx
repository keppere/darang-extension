// @vitest-environment happy-dom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { DashboardVariable } from '@shared/types/query.types';
import { DashboardToolbar, type DashboardToolbarProps } from './DashboardToolbar';

describe('DashboardToolbar', () => {
  const baseProps: DashboardToolbarProps = {
    isEditMode: false,
    isRunning: false,
    onRunAll: vi.fn(),
    onToggleEditMode: vi.fn(),
    onAddWidget: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('with no new props the toolbar renders exactly the old controls', () => {
    render(<DashboardToolbar {...baseProps} />);

    // Old controls
    expect(screen.getByTitle('Run all widgets')).toBeDefined();
    expect(screen.getByTitle('Switch to Edit Layout')).toBeDefined();
    expect(screen.queryByTitle('Add Widget')).toBeNull();

    // No new controls rendered
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(/Reset \d+ widget/i)).toBeNull();
    expect(screen.queryByText(/Updated/i)).toBeNull();
  });

  it('edit-mode Add button still shows only in edit mode', () => {
    const { rerender } = render(<DashboardToolbar {...baseProps} isEditMode={false} />);
    expect(screen.queryByTitle('Add Widget')).toBeNull();
    expect(screen.getByTitle('Switch to Edit Layout')).toBeDefined();

    rerender(<DashboardToolbar {...baseProps} isEditMode={true} />);
    expect(screen.getByTitle('Add Widget')).toBeDefined();
    expect(screen.getByTitle('Switch to View mode')).toBeDefined();
  });

  it('each control appears only with its props', () => {
    // Only time range
    const { rerender } = render(
      <DashboardToolbar {...baseProps} timeRange="1h" onTimeRangeChange={vi.fn()} />
    );
    expect(screen.getByRole('combobox', { name: 'Time range' })).toBeDefined();
    expect(screen.queryByRole('combobox', { name: 'Auto-refresh' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Time zone' })).toBeNull();

    // Only refresh interval
    rerender(
      <DashboardToolbar {...baseProps} refreshInterval="5m" onRefreshIntervalChange={vi.fn()} />
    );
    expect(screen.queryByRole('combobox', { name: 'Time range' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Auto-refresh' })).toBeDefined();
    expect(screen.queryByRole('combobox', { name: 'Time zone' })).toBeNull();

    // Only timezone
    rerender(<DashboardToolbar {...baseProps} timezone="UTC" onTimezoneChange={vi.fn()} />);
    expect(screen.queryByRole('combobox', { name: 'Time range' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Auto-refresh' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Time zone' })).toBeDefined();
  });

  it('time range callback receives the chosen key and does not fire if unchanged', () => {
    const onTimeRangeChange = vi.fn();
    render(
      <DashboardToolbar {...baseProps} timeRange="1h" onTimeRangeChange={onTimeRangeChange} />
    );

    const combobox = screen.getByRole('combobox', { name: 'Time range' });
    expect(combobox.textContent).toContain('Last 1 hour');

    // Open dropdown
    fireEvent.click(combobox);
    const option = screen.getByText('Last 24 hours');
    fireEvent.click(option);

    expect(onTimeRangeChange).toHaveBeenCalledTimes(1);
    expect(onTimeRangeChange).toHaveBeenCalledWith('24h');

    // Selecting the same value should not fire callback
    fireEvent.click(combobox);
    // The trigger keeps showing the current range while the popover is open; the preset comes last.
    const sameOption = screen.getAllByText('Last 1 hour').at(-1)!;
    fireEvent.click(sameOption);
    expect(onTimeRangeChange).toHaveBeenCalledTimes(1);
  });

  it('starts the names of the time ranges on the left, the chosen one ticked on the right', () => {
    render(<DashboardToolbar {...baseProps} timeRange="1h" onTimeRangeChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
    const preset = screen.getByRole('button', { name: /Last 24 hours/ });
    // Without the mark the button's own centring wins.
    expect(preset.className).toContain('justify-between!');
  });

  it('refresh interval callback receives the chosen key', () => {
    const onRefreshIntervalChange = vi.fn();
    render(
      <DashboardToolbar
        {...baseProps}
        refreshInterval="off"
        onRefreshIntervalChange={onRefreshIntervalChange}
      />
    );

    const combobox = screen.getByRole('combobox', { name: 'Auto-refresh' });
    expect(combobox.textContent).toContain('Off (Disable)');

    fireEvent.click(combobox);
    const option = screen.getByText('5 minutes');
    fireEvent.click(option);

    expect(onRefreshIntervalChange).toHaveBeenCalledTimes(1);
    expect(onRefreshIntervalChange).toHaveBeenCalledWith('5m');
  });

  it('time zone callback receives the chosen key', () => {
    const onTimezoneChange = vi.fn();
    render(
      <DashboardToolbar {...baseProps} timezone="local" onTimezoneChange={onTimezoneChange} />
    );

    const combobox = screen.getByRole('combobox', { name: 'Time zone' });
    expect(combobox.textContent).toContain('Browser local');

    fireEvent.click(combobox);
    const option = screen.getByText('Tokyo');
    fireEvent.click(option);

    expect(onTimezoneChange).toHaveBeenCalledTimes(1);
    expect(onTimezoneChange).toHaveBeenCalledWith('Asia/Tokyo');
  });

  it('the unknown time zone is shown as an option', () => {
    render(
      <DashboardToolbar {...baseProps} timezone="Pacific/Galapagos" onTimezoneChange={vi.fn()} />
    );

    const combobox = screen.getByRole('combobox', { name: 'Time zone' });
    expect(combobox.textContent).toContain('Pacific/Galapagos');

    fireEvent.click(combobox);
    expect(screen.getByText('Pacific/Galapagos')).toBeDefined();
  });

  it('the reset button appears at count > 0 only and fires once', () => {
    const onResetOverrides = vi.fn();

    // Count is 0 -> not shown
    const { rerender } = render(
      <DashboardToolbar
        {...baseProps}
        overriddenWidgetCount={0}
        onResetOverrides={onResetOverrides}
      />
    );
    expect(screen.queryByRole('button', { name: /reset.*override/i })).toBeNull();

    // Count > 0 with callback -> shown in both view and edit mode
    rerender(
      <DashboardToolbar
        {...baseProps}
        isEditMode={false}
        overriddenWidgetCount={3}
        onResetOverrides={onResetOverrides}
      />
    );
    const btn = screen.getByRole('button', { name: 'Reset 3 widget overrides' });
    expect(btn).toBeDefined();
    expect(btn.getAttribute('title')).toBe(
      '3 widgets use their own time range or refresh. Click to make them follow the dashboard.'
    );

    fireEvent.click(btn);
    expect(onResetOverrides).toHaveBeenCalledTimes(1);

    // Also check 1 override wording
    rerender(
      <DashboardToolbar
        {...baseProps}
        isEditMode={true}
        overriddenWidgetCount={1}
        onResetOverrides={onResetOverrides}
      />
    );
    expect(screen.getByRole('button', { name: 'Reset 1 widget override' })).toBeDefined();

    // If onResetOverrides is not passed, not shown
    rerender(<DashboardToolbar {...baseProps} overriddenWidgetCount={3} />);
    expect(screen.queryByRole('button', { name: /reset.*override/i })).toBeNull();
  });

  it('the variables row appears only with variables and forwards a value change', () => {
    const onVariableChange = vi.fn();
    const variables: DashboardVariable[] = [
      {
        name: 'env',
        label: 'Environment',
        type: 'textbox',
        value: 'prod',
        options: []
      }
    ];

    // Empty variables -> no row
    const { rerender } = render(
      <DashboardToolbar {...baseProps} variables={[]} onVariableChange={onVariableChange} />
    );
    expect(screen.queryByText('Environment')).toBeNull();

    // With variables -> row rendered
    rerender(
      <DashboardToolbar {...baseProps} variables={variables} onVariableChange={onVariableChange} />
    );
    expect(screen.getByText('Environment')).toBeDefined();

    const input = screen.getByPlaceholderText('Value...');
    expect((input as HTMLInputElement).value).toBe('prod');

    fireEvent.change(input, { target: { value: 'staging' } });
    expect(onVariableChange).toHaveBeenCalledWith('env', 'staging');
  });

  it('"Updated" text formats from lastUpdatedAt', () => {
    const timestamp = new Date('2026-10-15T09:42:15').getTime();
    const { rerender } = render(<DashboardToolbar {...baseProps} lastUpdatedAt={undefined} />);
    expect(screen.queryByText(/Updated/i)).toBeNull();

    rerender(<DashboardToolbar {...baseProps} lastUpdatedAt={timestamp} />);
    const updatedEl = screen.getByText('Updated 09:42:15');
    expect(updatedEl).toBeDefined();
    expect(updatedEl.getAttribute('title')).toBe(new Date(timestamp).toLocaleString());
  });

  it('controls stay enabled while isRunning is true', () => {
    render(
      <DashboardToolbar
        {...baseProps}
        isRunning={true}
        timeRange="1h"
        onTimeRangeChange={vi.fn()}
        refreshInterval="5m"
        onRefreshIntervalChange={vi.fn()}
        timezone="local"
        onTimezoneChange={vi.fn()}
      />
    );

    // Run all button is disabled
    expect(screen.getByTitle('Run all widgets')).toHaveProperty('disabled', true);

    // Comboboxes stay enabled
    const timeCombobox = screen.getByRole('combobox', { name: 'Time range' });
    expect(timeCombobox.className).not.toContain('cursor-not-allowed');
    expect(timeCombobox.getAttribute('tabindex')).toBe('0');

    const refreshCombobox = screen.getByRole('combobox', { name: 'Auto-refresh' });
    expect(refreshCombobox.className).not.toContain('cursor-not-allowed');

    const tzCombobox = screen.getByRole('combobox', { name: 'Time zone' });
    expect(tzCombobox.className).not.toContain('cursor-not-allowed');
  });

  describe('absolute time range picker', () => {
    it('opens popover showing relative presets and wall-clock inputs in dashboard timezone', () => {
      render(
        <DashboardToolbar
          {...baseProps}
          timeRange="1h"
          timezone="UTC"
          onTimeRangeChange={vi.fn()}
        />
      );

      const trigger = screen.getByRole('combobox', { name: 'Time range' });
      fireEvent.click(trigger);

      expect(screen.getByText('Presets')).toBeDefined();
      expect(screen.getByText('Last 15 minutes')).toBeDefined();
      expect(screen.getByText('Custom range')).toBeDefined();
      expect(screen.getByLabelText('From')).toBeDefined();
      expect(screen.getByLabelText('To')).toBeDefined();
      expect(screen.getByRole('button', { name: 'Apply' })).toBeDefined();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDefined();
    });

    it('disables Apply and shows inline error when from >= to or format is invalid', () => {
      render(
        <DashboardToolbar
          {...baseProps}
          timeRange="1h"
          timezone="UTC"
          onTimeRangeChange={vi.fn()}
        />
      );

      const trigger = screen.getByRole('combobox', { name: 'Time range' });
      fireEvent.click(trigger);

      const fromInput = screen.getByLabelText('From');
      const toInput = screen.getByLabelText('To');
      const applyBtn = screen.getByRole('button', { name: 'Apply' });

      // Inverted bounds
      fireEvent.change(fromInput, { target: { value: '2025-06-02 12:00:00' } });
      fireEvent.change(toInput, { target: { value: '2025-06-01 12:00:00' } });
      expect(screen.getByRole('alert').textContent).toBe('Start time must be before end time');
      expect(applyBtn).toHaveProperty('disabled', true);

      // Equal bounds
      fireEvent.change(toInput, { target: { value: '2025-06-02 12:00:00' } });
      expect(screen.getByRole('alert').textContent).toBe('Start time must be before end time');
      expect(applyBtn).toHaveProperty('disabled', true);

      // Malformed date
      fireEvent.change(fromInput, { target: { value: 'not-a-date' } });
      expect(screen.getByRole('alert').textContent).toBe(
        'Invalid date format (use YYYY-MM-DD HH:mm:ss)'
      );
      expect(applyBtn).toHaveProperty('disabled', true);

      // Empty field
      fireEvent.change(fromInput, { target: { value: '' } });
      expect(screen.getByRole('alert').textContent).toBe('Enter both start and end time');
      expect(applyBtn).toHaveProperty('disabled', true);
    });

    it('converts wall-clock inputs to UTC ISO instants in UTC timezone', () => {
      const onTimeRangeChange = vi.fn();
      render(
        <DashboardToolbar
          {...baseProps}
          timeRange="1h"
          timezone="UTC"
          onTimeRangeChange={onTimeRangeChange}
        />
      );

      fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
      fireEvent.change(screen.getByLabelText('From'), {
        target: { value: '2025-05-10 08:00:00' }
      });
      fireEvent.change(screen.getByLabelText('To'), {
        target: { value: '2025-05-10 12:00:00' }
      });

      const applyBtn = screen.getByRole('button', { name: 'Apply' });
      expect(applyBtn).toHaveProperty('disabled', false);
      fireEvent.click(applyBtn);

      expect(onTimeRangeChange).toHaveBeenCalledTimes(1);
      expect(onTimeRangeChange).toHaveBeenCalledWith(
        '2025-05-10T08:00:00.000Z/2025-05-10T12:00:00.000Z'
      );
    });

    it('converts wall-clock inputs to UTC ISO instants in America/New_York (EDT UTC-4)', () => {
      const onTimeRangeChange = vi.fn();
      render(
        <DashboardToolbar
          {...baseProps}
          timeRange="1h"
          timezone="America/New_York"
          onTimeRangeChange={onTimeRangeChange}
        />
      );

      fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
      fireEvent.change(screen.getByLabelText('From'), {
        target: { value: '2025-05-10 08:00:00' }
      });
      fireEvent.change(screen.getByLabelText('To'), {
        target: { value: '2025-05-10 12:00:00' }
      });

      const applyBtn = screen.getByRole('button', { name: 'Apply' });
      expect(applyBtn).toHaveProperty('disabled', false);
      fireEvent.click(applyBtn);

      expect(onTimeRangeChange).toHaveBeenCalledTimes(1);
      // 08:00 EDT = 12:00 UTC, 12:00 EDT = 16:00 UTC
      expect(onTimeRangeChange).toHaveBeenCalledWith(
        '2025-05-10T12:00:00.000Z/2025-05-10T16:00:00.000Z'
      );
    });

    it('displays formatted absolute range label on trigger when closed', () => {
      const absRange = '2025-05-10T12:00:00.000Z/2025-05-10T16:00:00.000Z';
      render(
        <DashboardToolbar
          {...baseProps}
          timeRange={absRange}
          timezone="America/New_York"
          onTimeRangeChange={vi.fn()}
        />
      );

      const trigger = screen.getByRole('combobox', { name: 'Time range' });
      expect(trigger.textContent).toContain(
        '2025-05-10 08:00 → 2025-05-10 12:00 (America/New_York)'
      );
    });

    it('cancel button closes the popover without firing onTimeRangeChange', () => {
      const onTimeRangeChange = vi.fn();
      render(
        <DashboardToolbar
          {...baseProps}
          timeRange="1h"
          timezone="UTC"
          onTimeRangeChange={onTimeRangeChange}
        />
      );

      fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
      fireEvent.change(screen.getByLabelText('From'), {
        target: { value: '2025-05-10 08:00:00' }
      });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(onTimeRangeChange).not.toHaveBeenCalled();
      expect(screen.queryByText('Custom range')).toBeNull();
    });
  });

  describe('Undo and Redo toolbar buttons', () => {
    it('renders undo and redo buttons with disabled states and tooltips', () => {
      const onUndo = vi.fn();
      const onRedo = vi.fn();

      const { rerender } = render(
        <DashboardToolbar
          {...baseProps}
          canUndo={false}
          canRedo={false}
          onUndo={onUndo}
          onRedo={onRedo}
        />
      );

      const undoBtn = screen.getByRole('button', { name: 'Undo' });
      const redoBtn = screen.getByRole('button', { name: 'Redo' });

      expect(undoBtn).toBeDefined();
      expect(redoBtn).toBeDefined();
      expect(undoBtn.hasAttribute('disabled')).toBe(true);
      expect(redoBtn.hasAttribute('disabled')).toBe(true);
      expect(undoBtn.getAttribute('title')).toMatch(/Undo \(/);
      expect(redoBtn.getAttribute('title')).toMatch(/Redo \(/);

      // Re-render with canUndo and canRedo true
      rerender(
        <DashboardToolbar
          {...baseProps}
          canUndo={true}
          canRedo={true}
          onUndo={onUndo}
          onRedo={onRedo}
        />
      );

      expect(undoBtn.hasAttribute('disabled')).toBe(false);
      expect(redoBtn.hasAttribute('disabled')).toBe(false);

      fireEvent.click(undoBtn);
      expect(onUndo).toHaveBeenCalledTimes(1);

      fireEvent.click(redoBtn);
      expect(onRedo).toHaveBeenCalledTimes(1);
    });
  });
});
