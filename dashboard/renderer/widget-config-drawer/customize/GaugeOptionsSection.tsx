import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { optionalNumber } from '../options/optionalNumber';
import { REDUCE_CALC_OPTIONS } from '@ext/dashboard/renderer/utils/fieldDisplay';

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
      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Calculation</label>
        <Combobox
          options={REDUCE_CALC_OPTIONS.map(o =>
            o.value === 'first' ? { ...o, label: 'First (default)' } : o
          )}
          value={options.valueCalc ?? 'first'}
          onChange={val =>
            opt(
              'valueCalc',
              val === 'first' ? undefined : (val as DashboardWidgetOptions['valueCalc'])
            )
          }
        />
        <span className="text-text-muted text-[10px]">
          How the value column's rows become one number
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Input
          label="Min value"
          type="number"
          value={options.gaugeMin !== undefined ? String(options.gaugeMin) : ''}
          placeholder="0"
          onChange={e => opt('gaugeMin', optionalNumber(e.target.value))}
        />
        <Input
          label="Max value"
          type="number"
          value={options.gaugeMax !== undefined ? String(options.gaugeMax) : ''}
          placeholder="100"
          onChange={e => opt('gaugeMax', optionalNumber(e.target.value))}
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
        value={options.gaugeProgressWidth !== undefined ? String(options.gaugeProgressWidth) : ''}
        placeholder="12"
        onChange={e => opt('gaugeProgressWidth', optionalNumber(e.target.value))}
      />

      <Input
        label="Tick count"
        type="number"
        min="2"
        max="20"
        value={options.gaugeTickCount !== undefined ? String(options.gaugeTickCount) : ''}
        placeholder="5"
        onChange={e => opt('gaugeTickCount', optionalNumber(e.target.value))}
      />

      <Checkbox
        checked={!!options.gaugeThresholdColoring}
        onChange={e => opt('gaugeThresholdColoring', e.target.checked)}
        label="Color arc by threshold steps"
      />
      <span className="text-text-muted -mt-2 text-[10px]">Edit the steps under Thresholds</span>
    </AccordionSection>
  );
}
