import type { DashboardWidgetType, DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { STACKABLE_TYPES } from './types';

interface LineOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  type: DashboardWidgetType;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function LineOptionsSection({
  isOpen,
  onToggle,
  type,
  options,
  setOptions
}: LineOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Line & area" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <Checkbox
          checked={!!options.smooth}
          onChange={e => opt('smooth', e.target.checked)}
          label="Smooth curves"
        />
        <Checkbox
          checked={options.plotNullValues !== false}
          onChange={e => opt('plotNullValues', e.target.checked)}
          label="Connect null values"
        />
        <Checkbox
          checked={!!options.area}
          onChange={e => opt('area', e.target.checked)}
          label="Area fill"
        />
        {STACKABLE_TYPES.includes(type) && (
          <Checkbox
            checked={!!options.stacked}
            onChange={e => opt('stacked', e.target.checked)}
            label="Stack series"
          />
        )}
      </div>

      {options.area && (
        <Input
          label="Area opacity (0.05 – 1.0)"
          type="number"
          step="0.05"
          min="0.05"
          max="1.0"
          value={String(options.areaOpacity ?? 0.15)}
          onChange={e => opt('areaOpacity', parseFloat(e.target.value) || 0.15)}
        />
      )}
    </AccordionSection>
  );
}
