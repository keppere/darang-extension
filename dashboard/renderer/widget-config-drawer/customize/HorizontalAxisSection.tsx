import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface HorizontalAxisSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  xAxisColumn: string;
  setXAxisColumn: (col: string) => void;
  availableColumns: string[];
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function HorizontalAxisSection({
  isOpen,
  onToggle,
  xAxisColumn,
  setXAxisColumn,
  availableColumns,
  options,
  setOptions
}: HorizontalAxisSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Horizontal axis" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">X-axis column</label>
        <Combobox
          options={[
            { value: '', label: '— Auto —' },
            ...availableColumns.map(col => ({ value: col, label: col }))
          ]}
          value={xAxisColumn}
          onChange={setXAxisColumn}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Label rotation</label>
        <Combobox
          options={[
            { value: '0', label: '0° (horizontal)' },
            { value: '30', label: '30°' },
            { value: '45', label: '45°' },
            { value: '60', label: '60°' },
            { value: '90', label: '90° (vertical)' }
          ]}
          value={String(options.slantLabels ?? 0)}
          onChange={val => opt('slantLabels', parseInt(val) || 0)}
        />
      </div>
    </AccordionSection>
  );
}
