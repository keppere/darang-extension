import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface GaugeOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function GaugeOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions
}: GaugeOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Gauge" isOpen={isOpen} onToggle={onToggle}>
      <div className="grid grid-cols-2 gap-2">
        <Input
          label="Min value"
          type="number"
          value={String(options.gaugeMin ?? 0)}
          onChange={e => opt('gaugeMin', parseFloat(e.target.value) || 0)}
        />
        <Input
          label="Max value"
          type="number"
          value={String(options.gaugeMax ?? 100)}
          onChange={e => opt('gaugeMax', parseFloat(e.target.value) || 100)}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Gauge style</label>
        <Combobox
          options={[
            { value: 'progress', label: 'Progress arc' },
            { value: 'pointer', label: 'Pointer needle' }
          ]}
          value={options.gaugeStyle || 'progress'}
          onChange={val => opt('gaugeStyle', val as DashboardWidgetOptions['gaugeStyle'])}
        />
      </div>

      <Input
        label="Arc width (px)"
        type="number"
        min="4"
        max="40"
        value={String(options.gaugeProgressWidth ?? 12)}
        onChange={e => opt('gaugeProgressWidth', parseInt(e.target.value) || 12)}
      />

      <Input
        label="Tick count"
        type="number"
        min="2"
        max="20"
        value={String(options.gaugeTickCount ?? 6)}
        onChange={e => opt('gaugeTickCount', parseInt(e.target.value) || 6)}
      />

      <Checkbox
        checked={!!options.gaugeThresholdColoring}
        onChange={e => opt('gaugeThresholdColoring', e.target.checked)}
        label="Color arc by threshold steps"
      />
    </AccordionSection>
  );
}
