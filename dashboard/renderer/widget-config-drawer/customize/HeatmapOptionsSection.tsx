import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface HeatmapOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function HeatmapOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions
}: HeatmapOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Heatmap" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Color scheme</label>
          <Combobox
            options={[
              { value: 'default', label: 'Default (blue)' },
              { value: 'warm', label: 'Warm (yellow → red)' },
              { value: 'cool', label: 'Cool (cyan → blue)' },
              { value: 'greens', label: 'Greens' },
              { value: 'reds', label: 'Reds' },
              { value: 'blues', label: 'Blues' },
              { value: 'spectral', label: 'Spectral' }
            ]}
            value={options.heatmapColorScheme || 'default'}
            onChange={val =>
              opt('heatmapColorScheme', val as DashboardWidgetOptions['heatmapColorScheme'])
            }
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Input
            label="Min value override"
            type="number"
            value={options.heatmapMinValue !== undefined ? String(options.heatmapMinValue) : ''}
            onChange={e =>
              opt('heatmapMinValue', e.target.value === '' ? undefined : parseFloat(e.target.value))
            }
            placeholder="Auto"
          />
          <Input
            label="Max value override"
            type="number"
            value={options.heatmapMaxValue !== undefined ? String(options.heatmapMaxValue) : ''}
            onChange={e =>
              opt('heatmapMaxValue', e.target.value === '' ? undefined : parseFloat(e.target.value))
            }
            placeholder="Auto"
          />
        </div>

        <Checkbox
          checked={!!options.heatmapShowLabels}
          onChange={e => opt('heatmapShowLabels', e.target.checked)}
          label="Show value labels in cells"
        />
      </div>
    </AccordionSection>
  );
}
