import type { DashboardWidgetType, DashboardWidgetOptions } from '@shared/types/query.types';
import { Input, Combobox, ColorPicker } from '@host/renderer/ui';
import type { ColorSwatch } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { resolveCssColor } from '@host/renderer/themeColors';
import { AXIS_TYPES } from './types';

interface TitlesSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  type: DashboardWidgetType;
  title: string;
  setTitle: (t: string) => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
  themeSwatches: ColorSwatch[];
}

export function TitlesSection({
  isOpen,
  onToggle,
  type,
  title,
  setTitle,
  options,
  setOptions,
  themeSwatches
}: TitlesSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection
      title={type === 'text' ? 'Title' : 'Chart & axis titles'}
      isOpen={isOpen}
      onToggle={onToggle}
    >
      <Input
        label="Widget Title"
        value={title}
        onChange={e => setTitle(e.target.value)}
        placeholder="Enter widget title..."
      />

      {AXIS_TYPES.includes(type) && (
        <div className="border-border/40 flex flex-col gap-2 border-t pt-2">
          <Input
            label="Horizontal axis title"
            value={options.hAxisTitle || ''}
            onChange={e => opt('hAxisTitle', e.target.value || undefined)}
            placeholder="e.g. Month"
          />

          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">
              Date format (when axis is a date/time column)
            </label>
            <Combobox
              options={[
                { value: 'auto', label: 'Auto' },
                { value: 'date', label: 'Date (Jul 9, 2026)' },
                { value: 'time', label: 'Time (09:16)' },
                { value: 'datetime', label: 'Date + time (Jul 9, 09:16)' },
                { value: 'iso', label: 'ISO (2026-07-09T09:16:00.000Z)' }
              ]}
              value={options.dateFormat || 'auto'}
              onChange={val => opt('dateFormat', val as DashboardWidgetOptions['dateFormat'])}
            />
          </div>

          {type !== 'heatmap' && (
            <Input
              label="Vertical axis title"
              value={options.vAxisTitle || ''}
              onChange={e => opt('vAxisTitle', e.target.value || undefined)}
              placeholder="e.g. Revenue"
            />
          )}

          {/* Axis title styling */}
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] uppercase">Axis title size</label>
              <Combobox
                options={[
                  { value: '0', label: 'Auto' },
                  { value: '10', label: '10' },
                  { value: '11', label: '11' },
                  { value: '12', label: '12' },
                  { value: '14', label: '14' },
                  { value: '16', label: '16' }
                ]}
                value={String(options.axisTitleFontSize || 0)}
                onChange={val => opt('axisTitleFontSize', Number(val) || undefined)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] uppercase">Axis title color</label>
              <ColorPicker
                allowNone
                noneValue="default"
                themeSwatches={themeSwatches}
                themeLabel="DARANG"
                value={
                  options.axisTitleColor ||
                  resolveCssColor(options.textColor || 'var(--color-text-muted)')
                }
                onChange={val => opt('axisTitleColor', val === 'default' ? undefined : val)}
              />
            </div>
          </div>
          <div className="border-border flex items-center gap-0.5 self-start rounded border p-0.5">
            <button
              type="button"
              title="Bold"
              onClick={() => opt('axisTitleBold', !options.axisTitleBold ? true : undefined)}
              className={`flex h-6 w-6 items-center justify-center rounded text-xs font-bold ${options.axisTitleBold ? 'bg-accent/20 text-accent' : 'text-text-secondary hover:bg-bg-surface-high'}`}
            >
              B
            </button>
            <button
              type="button"
              title="Italic"
              onClick={() => opt('axisTitleItalic', !options.axisTitleItalic ? true : undefined)}
              className={`flex h-6 w-6 items-center justify-center rounded text-xs italic ${options.axisTitleItalic ? 'bg-accent/20 text-accent' : 'text-text-secondary hover:bg-bg-surface-high'}`}
            >
              I
            </button>
          </div>
        </div>
      )}
    </AccordionSection>
  );
}
