import type { DashboardWidgetType, DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox, Combobox, Input, Button, ColorPicker } from '@host/renderer/ui';
import type { ColorSwatch } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { LINE_TYPES } from './types';

interface SeriesSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  type: DashboardWidgetType;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  seriesColorKeys: string[];
  paletteColors: string[];
  themeSwatches: ColorSwatch[];
}

export function SeriesSection({
  isOpen,
  onToggle,
  type,
  options,
  setOptions,
  seriesColorKeys,
  paletteColors,
  themeSwatches
}: SeriesSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Series" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <span className="text-text-muted text-[10px] font-semibold uppercase">Colors</span>
        {seriesColorKeys.length === 0 ? (
          <div className="text-text-muted text-[11px]">
            Run the query to see series/categories to color.
          </div>
        ) : (
          seriesColorKeys.map((key, i) => (
            <div key={key} className="flex items-center justify-between gap-2">
              <label className="text-text-secondary min-w-0 flex-1 truncate text-xs" title={key}>
                {key}
              </label>
              <ColorPicker
                allowNone
                noneValue=""
                themeSwatches={themeSwatches}
                themeLabel="DARANG"
                value={options.seriesColors?.[key] || paletteColors[i % paletteColors.length]}
                onChange={val => {
                  const next = { ...options.seriesColors };
                  if (val) next[key] = val;
                  else delete next[key];
                  opt('seriesColors', next);
                }}
              />
            </div>
          ))
        )}
        {!!options.seriesColors && Object.keys(options.seriesColors).length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="text-success border-success/30 hover:bg-success/10 h-7! self-start px-3! text-xs! font-medium!"
            onClick={() => opt('seriesColors', undefined)}
          >
            Reset series colors
          </Button>
        )}
      </div>

      {[...LINE_TYPES, 'scatter', 'xy'].includes(type) && (
        <div className="border-border/40 flex flex-col gap-2 border-t pt-2">
          <Checkbox
            checked={options.showPoints !== false}
            onChange={e => opt('showPoints', e.target.checked)}
            label="Show data points"
          />

          {options.showPoints !== false && (
            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1">
                <label className="text-text-muted text-[10px] uppercase">Point shape</label>
                <Combobox
                  options={[
                    { value: 'circle', label: 'Circle' },
                    { value: 'rect', label: 'Square' },
                    { value: 'triangle', label: 'Triangle' },
                    { value: 'diamond', label: 'Diamond' },
                    { value: 'pin', label: 'Pin' },
                    { value: 'arrow', label: 'Arrow' }
                  ]}
                  value={options.pointShape || 'circle'}
                  onChange={val => opt('pointShape', val as DashboardWidgetOptions['pointShape'])}
                />
              </div>
              <Input
                label="Point size (px)"
                type="number"
                value={String(options.pointSize || 6)}
                onChange={e => opt('pointSize', parseInt(e.target.value) || 6)}
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <Input
              label="Line width (px)"
              type="number"
              value={String(options.lineWidth || 2)}
              onChange={e => opt('lineWidth', parseInt(e.target.value) || 2)}
            />
            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] uppercase">Dash type</label>
              <Combobox
                options={[
                  { value: 'solid', label: 'Solid' },
                  { value: 'dashed', label: 'Dashed' },
                  { value: 'dotted', label: 'Dotted' }
                ]}
                value={options.lineDashType || 'solid'}
                onChange={val => opt('lineDashType', val as DashboardWidgetOptions['lineDashType'])}
              />
            </div>
          </div>

          <div className="border-border/40 flex flex-col gap-2 border-t pt-1">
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
                  value={options.dataLabelPosition || 'top'}
                  onChange={val =>
                    opt('dataLabelPosition', val as DashboardWidgetOptions['dataLabelPosition'])
                  }
                />
              </div>
            )}
          </div>
        </div>
      )}
    </AccordionSection>
  );
}
