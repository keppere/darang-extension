import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface LogsOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  availableColumns: string[];
}

export function LogsOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions,
  availableColumns
}: LogsOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Logs" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Level column</label>
          <Combobox
            options={[
              { value: '', label: '— None —' },
              ...availableColumns.map(col => ({ value: col, label: col }))
            ]}
            value={options.logsLevelColumn || ''}
            onChange={val => opt('logsLevelColumn', val || undefined)}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Timestamp column</label>
          <Combobox
            options={[
              { value: '', label: '— None —' },
              ...availableColumns.map(col => ({ value: col, label: col }))
            ]}
            value={options.logsTimestampColumn || ''}
            onChange={val => opt('logsTimestampColumn', val || undefined)}
          />
        </div>

        <Checkbox
          checked={!!options.logsWrapLines}
          onChange={e => opt('logsWrapLines', e.target.checked)}
          label="Wrap long lines"
        />
      </div>
    </AccordionSection>
  );
}
