import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface BarGaugeOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function BarGaugeOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions
}: BarGaugeOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Bar gauge" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Orientation</label>
          <Combobox
            options={[
              { value: 'horizontal', label: 'Horizontal bars' },
              { value: 'vertical', label: 'Vertical bars' }
            ]}
            value={options.barGaugeOrientation || 'horizontal'}
            onChange={val =>
              opt('barGaugeOrientation', val as DashboardWidgetOptions['barGaugeOrientation'])
            }
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Display mode</label>
          <Combobox
            options={[
              { value: 'basic', label: 'Basic' },
              { value: 'gradient', label: 'Gradient' },
              { value: 'lcd', label: 'LCD segmented' }
            ]}
            value={options.barGaugeMode || 'basic'}
            onChange={val => opt('barGaugeMode', val as DashboardWidgetOptions['barGaugeMode'])}
          />
        </div>

        <Input
          label="Row height (px)"
          type="number"
          min="16"
          max="80"
          value={String(options.barGaugeRowHeight ?? 28)}
          onChange={e => opt('barGaugeRowHeight', parseInt(e.target.value) || 28)}
        />

        <div className="grid grid-cols-2 gap-2">
          <Input
            label="Min"
            type="number"
            value={String(options.gaugeMin ?? 0)}
            onChange={e => opt('gaugeMin', parseFloat(e.target.value) || 0)}
          />
          <Input
            label="Max"
            type="number"
            value={String(options.gaugeMax ?? 100)}
            onChange={e => opt('gaugeMax', parseFloat(e.target.value) || 100)}
          />
        </div>
      </div>
    </AccordionSection>
  );
}
