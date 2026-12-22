import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface RadarOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function RadarOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions
}: RadarOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Radar" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Web shape</label>
          <Combobox
            options={[
              { value: 'polygon', label: 'Polygon' },
              { value: 'circle', label: 'Circle' }
            ]}
            value={options.radarShape || 'polygon'}
            onChange={val => opt('radarShape', val as DashboardWidgetOptions['radarShape'])}
          />
        </div>

        <Input
          label="Fill opacity (0 – 1)"
          type="number"
          step="0.05"
          min="0"
          max="1"
          value={String(options.radarFillOpacity ?? 0.2)}
          onChange={e => opt('radarFillOpacity', parseFloat(e.target.value) ?? 0.2)}
        />

        <Checkbox
          checked={options.radarShowSymbols !== false}
          onChange={e => opt('radarShowSymbols', e.target.checked)}
          label="Show vertex symbols"
        />
      </div>
    </AccordionSection>
  );
}
