import type { DashboardWidgetType, DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox, Combobox, Input, ColorPicker } from '@host/renderer/ui';
import type { ColorSwatch } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { resolveCssColor } from '@host/renderer/themeColors';

interface PieOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  type: DashboardWidgetType;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  themeSwatches: ColorSwatch[];
}

export function PieOptionsSection({
  isOpen,
  onToggle,
  type,
  options,
  setOptions,
  themeSwatches
}: PieOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Pie & doughnut" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <Checkbox
          checked={type === 'doughnut' || !!options.donut}
          onChange={e => opt('donut', e.target.checked)}
          label="Donut cutout"
        />

        {(type === 'doughnut' || options.donut) && (
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Inner radius</label>
            <Combobox
              options={[
                { value: '30%', label: 'Small (30%)' },
                { value: '40%', label: 'Medium (40%)' },
                { value: '55%', label: 'Large (55%)' },
                { value: '65%', label: 'Extra large (65%)' }
              ]}
              value={options.donutInnerRadius || '40%'}
              onChange={val => opt('donutInnerRadius', val)}
            />
          </div>
        )}

        <Checkbox
          checked={!!options.pieShowLabels}
          onChange={e => opt('pieShowLabels', e.target.checked)}
          label="Always show slice labels"
        />

        {options.pieShowLabels && (
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Label format</label>
            <Combobox
              options={[
                { value: 'name+percent', label: 'Name + Percent' },
                { value: 'name', label: 'Name only' },
                { value: 'value', label: 'Value only' },
                { value: 'percent', label: 'Percent only' }
              ]}
              value={options.pieLabelFormat || 'name+percent'}
              onChange={val =>
                opt('pieLabelFormat', val as DashboardWidgetOptions['pieLabelFormat'])
              }
            />
          </div>
        )}

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Rose chart mode</label>
          <Combobox
            options={[
              { value: 'none', label: 'Standard pie' },
              { value: 'radius', label: 'Nightingale — radius' },
              { value: 'area', label: 'Nightingale — area' }
            ]}
            value={options.roseType || 'none'}
            onChange={val => opt('roseType', val === 'none' ? undefined : val)}
          />
        </div>

        <div className="border-border/40 grid grid-cols-2 gap-2 border-t pt-2">
          <Input
            label="Slice border (px)"
            type="number"
            min="0"
            max="8"
            value={String(options.pieBorderWidth ?? 1)}
            onChange={e => opt('pieBorderWidth', parseInt(e.target.value) || 0)}
          />
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Border color</label>
            <ColorPicker
              allowNone
              noneValue="transparent"
              themeSwatches={themeSwatches}
              themeLabel="DARANG"
              value={
                options.pieBorderColor === 'surface'
                  ? resolveCssColor('var(--color-bg-surface)')
                  : options.pieBorderColor || resolveCssColor('var(--color-bg-surface)')
              }
              onChange={val => opt('pieBorderColor', val)}
            />
          </div>
        </div>
      </div>
    </AccordionSection>
  );
}
