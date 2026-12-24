import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox, Combobox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { optionalNumber } from '../options/optionalNumber';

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

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Bar color</label>
          <Combobox
            options={[
              { value: 'palette', label: 'Palette (one color per bar)' },
              { value: 'thresholds', label: 'Threshold step of its value' }
            ]}
            value={options.barGaugeColorMode ?? 'palette'}
            onChange={val =>
              opt(
                'barGaugeColorMode',
                val === 'palette' ? undefined : (val as DashboardWidgetOptions['barGaugeColorMode'])
              )
            }
          />
        </div>

        <Checkbox
          checked={options.barGaugeShowValue !== false}
          onChange={e => opt('barGaugeShowValue', e.target.checked ? undefined : false)}
          label="Show values"
        />

        <Input
          label="Bar thickness (px)"
          type="number"
          min="4"
          max="80"
          value={options.barGaugeRowHeight !== undefined ? String(options.barGaugeRowHeight) : ''}
          placeholder="14"
          onChange={e => opt('barGaugeRowHeight', optionalNumber(e.target.value))}
        />

        <div className="grid grid-cols-2 gap-2">
          <Input
            label="Min"
            type="number"
            value={options.gaugeMin !== undefined ? String(options.gaugeMin) : ''}
            placeholder="0"
            onChange={e => opt('gaugeMin', optionalNumber(e.target.value))}
          />
          <Input
            label="Max"
            type="number"
            value={options.gaugeMax !== undefined ? String(options.gaugeMax) : ''}
            placeholder="From data"
            onChange={e => opt('gaugeMax', optionalNumber(e.target.value))}
          />
        </div>
      </div>
    </AccordionSection>
  );
}
