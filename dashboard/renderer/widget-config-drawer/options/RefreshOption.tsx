import { useMemo } from 'react';
import { Combobox } from '@host/renderer/ui';

interface RefreshOptionProps {
  refreshInterval: string;
  setRefreshInterval: (ri: string) => void;
  refreshOptions: { value: string; label: string }[];
  dashboardRefreshInterval?: string;
}

export function RefreshOption({
  refreshInterval,
  setRefreshInterval,
  refreshOptions,
  dashboardRefreshInterval
}: RefreshOptionProps) {
  const effectiveDashInterval = dashboardRefreshInterval || 'off';
  const dashLabel =
    refreshOptions.find(opt => opt.value === effectiveDashInterval)?.label || effectiveDashInterval;

  const comboboxOptions = useMemo(() => {
    const defaultOption = {
      value: '',
      label: `Dashboard default (${dashLabel})`
    };
    return [defaultOption, ...refreshOptions.filter(opt => opt.value !== '')];
  }, [dashLabel, refreshOptions]);

  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-text-muted text-[10px] font-semibold uppercase">Auto-Refresh</label>
      <Combobox options={comboboxOptions} value={refreshInterval} onChange={setRefreshInterval} />
    </div>
  );
}
