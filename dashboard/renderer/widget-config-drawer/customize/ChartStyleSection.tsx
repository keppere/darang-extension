import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Combobox, Checkbox, Button, ColorPicker } from '@host/renderer/ui';
import type { ColorSwatch } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface ChartStyleSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  themeSwatches: ColorSwatch[];
  colorPalettes: { value: string; label: string }[];
  /** False for a widget that draws text: the palette, padding and crosshair change nothing there. */
  isChart: boolean;
}

export function ChartStyleSection({
  isOpen,
  onToggle,
  options,
  setOptions,
  themeSwatches,
  colorPalettes,
  isChart
}: ChartStyleSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Chart style" isOpen={isOpen} onToggle={onToggle}>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Background</label>
          <ColorPicker
            allowNone
            noneValue="none"
            themeSwatches={themeSwatches}
            themeLabel="DARANG"
            value={options.backgroundColor || 'none'}
            onChange={val => opt('backgroundColor', val)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Font</label>
          <Combobox
            options={[
              { value: 'default', label: 'Theme Default' },
              { value: 'Inter, sans-serif', label: 'Inter' },
              { value: 'Roboto, sans-serif', label: 'Roboto' },
              { value: 'Arial, sans-serif', label: 'Arial' },
              { value: 'Georgia, serif', label: 'Georgia' },
              { value: 'Courier New, monospace', label: 'Monospace' }
            ]}
            value={options.fontFamily || 'default'}
            onChange={val => opt('fontFamily', val)}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Border color</label>
        <ColorPicker
          allowNone
          noneValue="none"
          themeSwatches={themeSwatches}
          themeLabel="DARANG"
          value={options.borderColor || 'none'}
          onChange={val => opt('borderColor', val)}
        />
      </div>

      {isChart && (
        <>
          <div className="border-border/40 flex flex-col gap-1 border-t pt-1.5">
            <label className="text-text-muted text-[10px] font-semibold uppercase">
              Color Palette
            </label>
            <Combobox
              options={colorPalettes}
              value={options.colorPalette || 'default'}
              onChange={val => opt('colorPalette', val)}
            />
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <Checkbox
              checked={!!options.maximize}
              onChange={e => opt('maximize', e.target.checked)}
              label="Maximize (hide padding)"
            />
            <Checkbox
              checked={!!options.compareMode}
              onChange={e => opt('compareMode', e.target.checked)}
              label="Compare mode (crosshair)"
            />
          </div>
        </>
      )}

      <div className="pt-0.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="text-success border-success/30 hover:bg-success/10 h-7! px-3! text-xs! font-medium!"
          onClick={() =>
            setOptions({
              ...options,
              maximize: false,
              compareMode: false,
              backgroundColor: 'none',
              borderColor: 'none',
              fontFamily: 'default',
              colorPalette: 'default'
            })
          }
        >
          Reset style
        </Button>
      </div>
    </AccordionSection>
  );
}
