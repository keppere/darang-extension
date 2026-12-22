import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface FunnelOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function FunnelOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions
}: FunnelOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Funnel" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Sort order</label>
          <Combobox
            options={[
              { value: 'descending', label: 'Descending (largest first)' },
              { value: 'ascending', label: 'Ascending (smallest first)' },
              { value: 'none', label: 'None (data order)' }
            ]}
            value={options.funnelSort || 'descending'}
            onChange={val => opt('funnelSort', val as DashboardWidgetOptions['funnelSort'])}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Label position</label>
          <Combobox
            options={[
              { value: 'inside', label: 'Inside segment' },
              { value: 'left', label: 'Left of funnel' },
              { value: 'right', label: 'Right of funnel' }
            ]}
            value={options.funnelLabelPosition || 'inside'}
            onChange={val =>
              opt('funnelLabelPosition', val as DashboardWidgetOptions['funnelLabelPosition'])
            }
          />
        </div>

        <Input
          label="Gap between segments (px)"
          type="number"
          min="0"
          max="20"
          value={String(options.funnelGap ?? 2)}
          onChange={e => opt('funnelGap', parseInt(e.target.value) ?? 2)}
        />
      </div>
    </AccordionSection>
  );
}
