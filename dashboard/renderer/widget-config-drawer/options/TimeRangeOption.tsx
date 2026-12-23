import { useMemo } from 'react';
import { Combobox } from '@host/renderer/ui';
import {
  resolveTimeRange,
  formatTimestamp,
  isValidAbsoluteRange,
  formatTimeRangeLabel
} from '@ext/dashboard/renderer/utils/dashboard';

interface TimeRangeOptionProps {
  timeRange: string;
  setTimeRange: (tr: string) => void;
  timeRangeOptions: { value: string; label: string }[];
  dashboardTimeRange?: string;
  dashboardTimezone?: string;
}

export function TimeRangeOption({
  timeRange,
  setTimeRange,
  timeRangeOptions,
  dashboardTimeRange,
  dashboardTimezone
}: TimeRangeOptionProps) {
  const effectiveDashRange = dashboardTimeRange || '1h';
  const dashLabel =
    timeRangeOptions.find(opt => opt.value === effectiveDashRange)?.label ||
    (isValidAbsoluteRange(effectiveDashRange)
      ? formatTimeRangeLabel(effectiveDashRange, dashboardTimezone)
      : effectiveDashRange);

  const comboboxOptions = useMemo(() => {
    const defaultOption = {
      value: '',
      label: `Dashboard default (${dashLabel})`
    };
    return [defaultOption, ...timeRangeOptions.filter(opt => opt.value !== '')];
  }, [dashLabel, timeRangeOptions]);

  const { timeFromStr, timeToStr } = useMemo(() => {
    const effectiveRange = timeRange || dashboardTimeRange || '1h';
    const { from, to } = resolveTimeRange(effectiveRange, dashboardTimezone);
    return {
      timeFromStr: `'${formatTimestamp(from, dashboardTimezone)}'`,
      timeToStr: `'${formatTimestamp(to, dashboardTimezone)}'`
    };
  }, [timeRange, dashboardTimeRange, dashboardTimezone]);

  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-text-muted text-[10px] font-semibold uppercase">Time Range</label>
      <Combobox options={comboboxOptions} value={timeRange} onChange={setTimeRange} />

      {timeRange !== '' && (
        <span className="text-text-muted text-xs">This widget uses its own time range.</span>
      )}

      <div className="bg-bg-panel border-border/60 flex flex-col gap-1 rounded border px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex items-center justify-between gap-1 overflow-hidden">
          <span className="text-accent shrink-0 font-medium">$__timeFrom():</span>
          <span className="text-text-secondary truncate text-right">{timeFromStr}</span>
        </div>
        <div className="flex items-center justify-between gap-1 overflow-hidden">
          <span className="text-accent shrink-0 font-medium">$__timeTo():</span>
          <span className="text-text-secondary truncate text-right">{timeToStr}</span>
        </div>
      </div>
    </div>
  );
}
