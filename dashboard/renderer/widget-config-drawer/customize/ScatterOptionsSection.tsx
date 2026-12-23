import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface ScatterOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  availableColumns: string[];
}

export function ScatterOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions,
  availableColumns
}: ScatterOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Scatter options" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <Input
          label="Point size (px)"
          type="number"
          min="2"
          max="40"
          value={String(options.pointSize ?? 8)}
          onChange={e => opt('pointSize', parseInt(e.target.value) || 8)}
        />

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Bubble size column</label>
          <Combobox
            options={[
              { value: '', label: '— None (uniform size) —' },
              ...availableColumns.map(col => ({ value: col, label: col }))
            ]}
            value={options.scatterBubbleSizeColumn || ''}
            onChange={val => opt('scatterBubbleSizeColumn', val || undefined)}
          />
        </div>

        {options.scatterBubbleSizeColumn && (
          <Input
            label="Bubble scale factor"
            type="number"
            min="0.1"
            max="10"
            step="0.1"
            value={String(options.scatterBubbleScale ?? 1)}
            onChange={e => opt('scatterBubbleScale', parseFloat(e.target.value) || 1)}
          />
        )}

        <Checkbox
          checked={!!options.scatterRegressionLine}
          onChange={e => opt('scatterRegressionLine', e.target.checked)}
          label="Show regression trend line"
        />

        {options.scatterRegressionLine && (
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Trendline type</label>
            <Combobox
              options={[
                { value: 'linear', label: 'Linear' },
                { value: 'exponential', label: 'Exponential' },
                { value: 'logarithmic', label: 'Logarithmic' },
                { value: 'power', label: 'Power' }
              ]}
              value={options.scatterTrendlineType || 'linear'}
              onChange={val =>
                opt('scatterTrendlineType', val as DashboardWidgetOptions['scatterTrendlineType'])
              }
            />
          </div>
        )}
      </div>
    </AccordionSection>
  );
}
