import type { DashboardWidgetType, DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface BarOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  type: DashboardWidgetType;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function BarOptionsSection({
  isOpen,
  onToggle,
  type,
  options,
  setOptions
}: BarOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Bar options" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Bar width</label>
        <Combobox
          options={[
            { value: 'auto', label: 'Auto' },
            { value: '20%', label: 'Narrow (20%)' },
            { value: '40%', label: 'Thin (40%)' },
            { value: '60%', label: 'Medium (60%)' },
            { value: '75%', label: 'Wide (75%)' },
            { value: '90%', label: 'Full (90%)' }
          ]}
          value={options.barWidth ? String(options.barWidth) : 'auto'}
          onChange={val => opt('barWidth', val === 'auto' ? undefined : val)}
        />
      </div>

      {['bar', 'column', 'stackedcolumn', 'stackedbar'].includes(type) && (
        <Checkbox
          checked={!!options.stacked}
          onChange={e => opt('stacked', e.target.checked)}
          label="Stack series"
        />
      )}

      {type === 'histogram' && (
        <>
          <Input
            label="Number of bins"
            type="number"
            min="2"
            max="200"
            value={String(options.histogramBins ?? 10)}
            onChange={e => opt('histogramBins', parseInt(e.target.value) || 10)}
          />
          <Checkbox
            checked={!!options.histogramShowLabels}
            onChange={e => opt('histogramShowLabels', e.target.checked)}
            label="Show frequency labels"
          />
        </>
      )}

      {[
        'column',
        'stackedcolumn',
        'stackedcolumn100',
        'bar',
        'stackedbar',
        'stackedbar100'
      ].includes(type) && (
        <div className="flex flex-col gap-2">
          <Checkbox
            checked={!!options.showDataLabels}
            onChange={e => opt('showDataLabels', e.target.checked)}
            label="Show data labels"
          />
          {options.showDataLabels && (
            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] uppercase">Label position</label>
              <Combobox
                options={[
                  { value: 'top', label: 'Top' },
                  { value: 'bottom', label: 'Bottom' },
                  { value: 'left', label: 'Left' },
                  { value: 'right', label: 'Right' },
                  { value: 'inside', label: 'Inside' }
                ]}
                value={
                  options.dataLabelPosition ||
                  (type.includes('bar') && !type.includes('column') ? 'right' : 'top')
                }
                onChange={val =>
                  opt('dataLabelPosition', val as DashboardWidgetOptions['dataLabelPosition'])
                }
              />
            </div>
          )}
        </div>
      )}
    </AccordionSection>
  );
}
