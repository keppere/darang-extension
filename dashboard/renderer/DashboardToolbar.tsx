import { useMemo, useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Clock,
  ChevronDown,
  Eye,
  PenSquare,
  PlusSquare,
  RefreshCw,
  Undo2,
  Redo2
} from 'lucide-react';
import type { DashboardVariable } from '@shared/types/query.types';
import { Button, Combobox, Input } from '@host/renderer/ui';
import { VariableValueControls } from './widget-config-drawer/VariableValueControls';
import { TIME_RANGE_OPTIONS, REFRESH_INTERVAL_OPTIONS, TIMEZONE_OPTIONS } from './dashboardOptions';
import { isMac, getShortcut } from '@host/renderer/platform';
import {
  formatTimeRangeLabel,
  resolveTimeRange,
  formatTimestamp,
  parseWallClockToDate
} from '@ext/dashboard/renderer/utils/dashboard';

export interface DashboardToolbarProps {
  isEditMode: boolean;
  isRunning?: boolean;
  onRunAll: () => void;
  onToggleEditMode: () => void;
  onAddWidget: () => void;

  timeRange?: string; // key from TIME_RANGE_OPTIONS or '<from>/<to>' ISO interval
  onTimeRangeChange?: (key: string) => void;
  refreshInterval?: string; // key from REFRESH_INTERVAL_OPTIONS, 'off' disables
  onRefreshIntervalChange?: (key: string) => void;
  timezone?: string; // 'local' | 'UTC' | IANA id
  onTimezoneChange?: (tz: string) => void;
  overriddenWidgetCount?: number; // widgets with their own range/refresh
  onResetOverrides?: () => void;
  variables?: DashboardVariable[];
  onVariableChange?: (name: string, value: string | string[]) => void;
  defaultConnectionId?: string;
  defaultDatabase?: string;
  lastUpdatedAt?: number; // epoch ms of the newest widget result

  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

function formatTime(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function DashboardToolbar({
  isEditMode,
  isRunning = false,
  onRunAll,
  onToggleEditMode,
  onAddWidget,
  timeRange,
  onTimeRangeChange,
  refreshInterval,
  onRefreshIntervalChange,
  timezone,
  onTimezoneChange,
  overriddenWidgetCount,
  onResetOverrides,
  variables,
  onVariableChange,
  defaultConnectionId,
  defaultDatabase,
  lastUpdatedAt,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo
}: DashboardToolbarProps) {
  const showTimeRange = timeRange !== undefined && onTimeRangeChange !== undefined;
  const showRefresh = refreshInterval !== undefined && onRefreshIntervalChange !== undefined;
  const showTimezone = timezone !== undefined && onTimezoneChange !== undefined;
  const showResetOverrides =
    overriddenWidgetCount !== undefined &&
    overriddenWidgetCount > 0 &&
    onResetOverrides !== undefined;
  const hasVariables = variables !== undefined && variables.length > 0;

  // Popover state for Time Range
  const [isTimePickerOpen, setIsTimePickerOpen] = useState(false);
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const timePickerTriggerRef = useRef<HTMLDivElement>(null);
  const timePickerDropdownRef = useRef<HTMLDivElement>(null);
  const [dropdownCoords, setDropdownCoords] = useState({ top: 0, left: 0 });

  // Synchronize wall-clock inputs when the time picker opens (or the range changes while open)
  const pickerSyncKey = isTimePickerOpen ? `${timeRange || '1h'}|${timezone ?? ''}` : null;
  const [syncedPickerKey, setSyncedPickerKey] = useState<string | null>(null);
  if (syncedPickerKey !== pickerSyncKey) {
    setSyncedPickerKey(pickerSyncKey);
    if (pickerSyncKey !== null) {
      const { from, to } = resolveTimeRange(timeRange || '1h', timezone);
      setFromInput(formatTimestamp(from, timezone));
      setToInput(formatTimestamp(to, timezone));
    }
  }

  // Position calculation for time picker dropdown
  useLayoutEffect(() => {
    if (isTimePickerOpen && timePickerTriggerRef.current) {
      const updatePosition = () => {
        if (!timePickerTriggerRef.current) return;
        const rect = timePickerTriggerRef.current.getBoundingClientRect();
        const popoverWidth = 460;
        // The popover is `position: fixed`, so viewport coordinates are used as they are.
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - popoverWidth - 8));
        setDropdownCoords({
          top: rect.bottom + 4,
          left
        });
      };
      updatePosition();
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', updatePosition, true);
      return () => {
        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', updatePosition, true);
      };
    }
  }, [isTimePickerOpen]);

  // Outside click dismiss
  useEffect(() => {
    if (!isTimePickerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        timePickerTriggerRef.current?.contains(target) ||
        timePickerDropdownRef.current?.contains(target)
      ) {
        return;
      }
      setIsTimePickerOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isTimePickerOpen]);

  // Keyboard navigation / dismiss
  const handleDropdownKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setIsTimePickerOpen(false);
      timePickerTriggerRef.current?.focus();
    }
  };

  // Wall-clock input validation
  const parsedFrom = useMemo(
    () => parseWallClockToDate(fromInput, timezone),
    [fromInput, timezone]
  );
  const parsedTo = useMemo(() => parseWallClockToDate(toInput, timezone), [toInput, timezone]);

  const inputError = useMemo(() => {
    if (!fromInput.trim() || !toInput.trim()) {
      return 'Enter both start and end time';
    }
    if (!parsedFrom || !parsedTo) {
      return 'Invalid date format (use YYYY-MM-DD HH:mm:ss)';
    }
    if (parsedFrom.getTime() >= parsedTo.getTime()) {
      return 'Start time must be before end time';
    }
    return null;
  }, [fromInput, toInput, parsedFrom, parsedTo]);

  const canApply = inputError === null;

  const handleApplyCustomRange = () => {
    if (!canApply || !parsedFrom || !parsedTo) return;
    const isoKey = `${parsedFrom.toISOString()}/${parsedTo.toISOString()}`;
    if (isoKey !== timeRange) {
      onTimeRangeChange?.(isoKey);
    }
    setIsTimePickerOpen(false);
  };

  const handleSelectPreset = (presetKey: string) => {
    if (presetKey !== timeRange) {
      onTimeRangeChange?.(presetKey);
    }
    setIsTimePickerOpen(false);
  };

  const currentRangeLabel = useMemo(() => {
    if (!timeRange) return 'Time range';
    return formatTimeRangeLabel(timeRange, timezone);
  }, [timeRange, timezone]);

  // The Combobox primitive has no accessible-name prop, so name its trigger from the wrapper.
  const setComboboxA11y = (name: string) => (el: HTMLDivElement | null) => {
    if (!el) return;
    const cb = el.querySelector('[role="combobox"]');
    if (cb) {
      cb.setAttribute('aria-label', name);
      cb.setAttribute('title', name);
    }
  };

  const refreshOptions = useMemo(() => {
    const refreshIcon = <RefreshCw size={12} className="text-text-muted shrink-0" />;
    const base = REFRESH_INTERVAL_OPTIONS.map(opt => ({ ...opt, icon: refreshIcon }));
    if (!refreshInterval || base.some(opt => opt.value === refreshInterval)) return base;
    return [...base, { value: refreshInterval, label: refreshInterval, icon: refreshIcon }];
  }, [refreshInterval]);

  const timezoneOptions = useMemo(() => {
    if (!timezone) return TIMEZONE_OPTIONS;
    const exists = TIMEZONE_OPTIONS.some(opt => opt.value === timezone);
    if (exists) return TIMEZONE_OPTIONS;
    return [...TIMEZONE_OPTIONS, { value: timezone, label: timezone }];
  }, [timezone]);

  const resetLabel = `Reset ${overriddenWidgetCount} widget ${overriddenWidgetCount === 1 ? 'override' : 'overrides'}`;
  const resetTitle = `${overriddenWidgetCount} widget${overriddenWidgetCount === 1 ? '' : 's'} use${overriddenWidgetCount === 1 ? 's' : ''} their own time range or refresh. Click to make them follow the dashboard.`;

  return (
    <div className="bg-bg-base border-border relative z-10 flex shrink-0 flex-col border-b select-none">
      <div className="flex min-h-(--header-height) shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-4 py-1">
        {/* Left Side Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={13} className={isRunning ? 'text-accent animate-spin' : ''} />}
            onClick={onRunAll}
            disabled={isRunning}
            title="Run all widgets"
          />

          {showTimeRange && (
            <div className="shrink-0" ref={setComboboxA11y('Time range')}>
              <div
                ref={timePickerTriggerRef}
                role="combobox"
                aria-label="Time range"
                title="Time range"
                aria-haspopup="dialog"
                aria-expanded={isTimePickerOpen}
                tabIndex={0}
                onClick={() => setIsTimePickerOpen(prev => !prev)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setIsTimePickerOpen(prev => !prev);
                  } else if (e.key === 'Escape') {
                    setIsTimePickerOpen(false);
                  }
                }}
                className="border-border bg-bg-surface hover:bg-bg-hover text-text-primary duration-fast focus:border-accent flex h-7 min-w-38 cursor-pointer items-center justify-between gap-1.5 rounded-md border px-2.5 text-xs transition-colors select-none focus:outline-none"
              >
                <div className="flex items-center gap-1.5 overflow-hidden">
                  <Clock size={12} className="text-text-muted shrink-0" />
                  <span className="truncate">{currentRangeLabel}</span>
                </div>
                <ChevronDown size={12} className="text-text-muted shrink-0" />
              </div>

              {isTimePickerOpen &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={timePickerDropdownRef}
                    onKeyDown={handleDropdownKeyDown}
                    className="bg-bg-elevated border-border text-text-primary animate-fade-in fixed z-9999 flex overflow-hidden rounded-md border shadow-lg"
                    style={{
                      top: dropdownCoords.top,
                      left: dropdownCoords.left
                    }}
                  >
                    {/* Left column: Presets */}
                    <div className="border-border flex max-h-[340px] w-48 flex-col overflow-y-auto border-r p-1.5">
                      <div className="text-text-muted px-2 py-1 text-[10px] font-semibold tracking-wider uppercase">
                        Presets
                      </div>
                      {TIME_RANGE_OPTIONS.map(opt => {
                        const isSelected = opt.value === timeRange;
                        return (
                          <Button
                            key={opt.value}
                            variant="ghost"
                            size="sm"
                            onClick={() => handleSelectPreset(opt.value)}
                            className={`w-full justify-between text-xs font-normal ${
                              isSelected
                                ? 'bg-bg-hover text-accent font-medium'
                                : 'text-text-primary'
                            }`}
                          >
                            <span>{opt.label}</span>
                            {isSelected && <span className="text-accent text-xs">✓</span>}
                          </Button>
                        );
                      })}
                    </div>

                    {/* Right column: Absolute Custom Range */}
                    <div className="flex w-64 flex-col justify-between gap-2.5 p-3">
                      <div className="flex flex-col gap-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-text-primary text-xs font-semibold">
                            Custom range
                          </span>
                          <span className="text-text-muted text-[10px]">{timezone || 'local'}</span>
                        </div>

                        <Input
                          label="From"
                          size="sm"
                          value={fromInput}
                          onChange={e => setFromInput(e.target.value)}
                          placeholder="YYYY-MM-DD HH:mm:ss"
                        />

                        <Input
                          label="To"
                          size="sm"
                          value={toInput}
                          onChange={e => setToInput(e.target.value)}
                          placeholder="YYYY-MM-DD HH:mm:ss"
                        />

                        {inputError && (
                          <div className="text-error text-[11px]" role="alert">
                            {inputError}
                          </div>
                        )}
                      </div>

                      <div className="border-border flex items-center justify-end gap-2 border-t pt-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setIsTimePickerOpen(false)}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={!canApply || isRunning}
                          onClick={handleApplyCustomRange}
                        >
                          Apply
                        </Button>
                      </div>
                    </div>
                  </div>,
                  document.body
                )}
            </div>
          )}

          {showRefresh && (
            <div className="w-34 shrink-0" ref={setComboboxA11y('Auto-refresh')}>
              <Combobox
                size="sm"
                options={refreshOptions}
                value={refreshInterval}
                onChange={val => {
                  if (val !== refreshInterval) onRefreshIntervalChange?.(val);
                }}
                placeholder="Auto-refresh"
                minDropdownWidth={140}
              />
            </div>
          )}

          {showTimezone && (
            <div className="w-36 shrink-0" ref={setComboboxA11y('Time zone')}>
              <Combobox
                size="sm"
                options={timezoneOptions}
                value={timezone}
                onChange={val => {
                  if (val !== timezone) onTimezoneChange?.(val);
                }}
                placeholder="Time zone"
                minDropdownWidth={180}
              />
            </div>
          )}

          {showResetOverrides && (
            <Button variant="secondary" size="sm" onClick={onResetOverrides} title={resetTitle}>
              {resetLabel}
            </Button>
          )}
        </div>

        {/* Right Side Controls */}
        <div className="flex shrink-0 items-center gap-2">
          {lastUpdatedAt !== undefined && (
            <span
              className="text-text-muted text-xs select-none"
              title={new Date(lastUpdatedAt).toLocaleString()}
            >
              Updated {formatTime(lastUpdatedAt)}
            </span>
          )}

          {onUndo !== undefined && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Undo2 size={13} />}
              onClick={onUndo}
              disabled={!canUndo}
              title={`Undo (${getShortcut('Ctrl+Z')})`}
              aria-label="Undo"
            />
          )}

          {onRedo !== undefined && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Redo2 size={13} />}
              onClick={onRedo}
              disabled={!canRedo}
              title={`Redo (${getShortcut(isMac ? 'Ctrl+Shift+Z' : 'Ctrl+Y')})`}
              aria-label="Redo"
            />
          )}

          <Button
            variant="secondary"
            size="sm"
            icon={isEditMode ? <Eye size={13} /> : <PenSquare size={13} />}
            onClick={onToggleEditMode}
            title={isEditMode ? 'Switch to View mode' : 'Switch to Edit Layout'}
            style={
              isEditMode
                ? { borderColor: 'var(--color-accent)', color: 'var(--color-accent)' }
                : undefined
            }
          />

          {isEditMode && (
            <Button
              variant="secondary"
              size="sm"
              icon={<PlusSquare size={13} />}
              onClick={onAddWidget}
              title="Add Widget"
            />
          )}
        </div>
      </div>

      {/* Second Row: Variables */}
      {hasVariables && (
        <div className="border-border border-t px-4 py-1.5">
          <VariableValueControls
            variables={variables}
            onChangeValue={onVariableChange ?? (() => {})}
            defaultConnectionId={defaultConnectionId}
            defaultDatabase={defaultDatabase}
          />
        </div>
      )}
    </div>
  );
}
