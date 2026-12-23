import type { DashboardWidgetType, DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox, Combobox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface GridlinesSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  type: DashboardWidgetType;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function GridlinesSection({
  isOpen,
  onToggle,
  type,
  options,
  setOptions
}: GridlinesSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Gridlines" isOpen={isOpen} onToggle={onToggle}>
      <Checkbox
        checked={options.showGrid !== false}
        onChange={e => opt('showGrid', e.target.checked)}
        label="Show gridlines"
      />

      {options.showGrid !== false && type !== 'heatmap' && (
        <div className="flex flex-col gap-1 pt-1">
          <label className="text-text-muted text-[10px] uppercase">Major gridline count</label>
          <Combobox
            options={[
              { value: '0', label: 'Auto' },
              { value: '2', label: '2' },
              { value: '4', label: '4' },
              { value: '5', label: '5' },
              { value: '6', label: '6' },
              { value: '8', label: '8' },
              { value: '10', label: '10' }
            ]}
            value={String(options.gridlineCount ?? 0)}
            onChange={val => opt('gridlineCount', parseInt(val) || undefined)}
          />
        </div>
      )}
    </AccordionSection>
  );
}
