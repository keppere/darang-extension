import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface TableOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  availableColumns: string[];
}

export function TableOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions,
  availableColumns
}: TableOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Table" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <Checkbox
          checked={!!options.tableStriped}
          onChange={e => opt('tableStriped', e.target.checked)}
          label="Striped alternate rows"
        />

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Color highlight column</label>
          <Combobox
            options={[
              { value: '', label: '— None —' },
              ...availableColumns.map(col => ({ value: col, label: col }))
            ]}
            value={options.tableColorColumn || ''}
            onChange={val => opt('tableColorColumn', val || undefined)}
          />
        </div>
      </div>
    </AccordionSection>
  );
}
