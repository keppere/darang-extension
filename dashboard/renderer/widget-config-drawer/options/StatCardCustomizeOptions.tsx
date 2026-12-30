import type { DashboardWidgetOptions, ThresholdStep } from '@shared/types/query.types';
import { Combobox, Input, Checkbox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { ColorOption } from './ColorOption';
import { FontOption } from './FontOption';
import { FontSizeOption } from './FontSizeOption';
import { TextFormatOption } from './TextFormatOption';
import { PrefixSuffixOption } from './PrefixSuffixOption';
import { ThresholdStepsEditor } from './ThresholdStepsEditor';
import { REDUCE_CALC_OPTIONS } from '@ext/dashboard/renderer/utils/fieldDisplay';

interface StatCardCustomizeOptionsProps {
  title: string;
  setTitle: (title: string) => void;
  options: DashboardWidgetOptions;
  opt: <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) => void;
  openAccordions: Record<string, boolean>;
  toggleAccordion: (key: string) => void;
  unit?: string;
  setUnit?: (u: string) => void;
  thresholdMode: 'absolute' | 'percentage';
  setThresholdMode: (m: 'absolute' | 'percentage') => void;
  thresholdSteps: ThresholdStep[];
  setThresholdSteps: (steps: ThresholdStep[]) => void;
}

export function StatCardCustomizeOptions({
  title,
  setTitle,
  options,
  opt,
  openAccordions,
  toggleAccordion,
  unit,
  setUnit,
  thresholdMode,
  setThresholdMode,
  thresholdSteps,
  setThresholdSteps
}: StatCardCustomizeOptionsProps) {
  return (
    <div className="flex flex-col">
      {/* ── 1. Chart Style (Title, Background Color, Border Color) ── */}
      <AccordionSection
        title="Chart style"
        isOpen={openAccordions.chartStyle !== false}
        onToggle={() => toggleAccordion('chartStyle')}
      >
        <div className="flex flex-col gap-3">
          <Input
            label="Widget Title"
            value={title}
            onChange={e => setTitle(e.target.value)}
            placeholder="Enter widget title..."
          />

          <div className="grid grid-cols-2 gap-3">
            <ColorOption
              label="Background Color"
              value={options.backgroundColor || ''}
              onChange={c => opt('backgroundColor', c)}
            />
            <ColorOption
              label="Border Color"
              value={options.borderColor || ''}
              onChange={c => opt('borderColor', c)}
            />
          </div>
        </div>
      </AccordionSection>

      {/* ── 2. Key Value (Value Font, Font Color, Font Size, Format, Prefix & Suffix) ── */}
      <AccordionSection
        title="Key value"
        isOpen={openAccordions.keyValue !== false}
        onToggle={() => toggleAccordion('keyValue')}
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Calculation</label>
            <Combobox
              options={REDUCE_CALC_OPTIONS.map(o =>
                o.value === 'last' ? { ...o, label: 'Last (default)' } : o
              )}
              value={options.statCalc ?? 'last'}
              onChange={val =>
                opt(
                  'statCalc',
                  val === 'last' ? undefined : (val as DashboardWidgetOptions['statCalc'])
                )
              }
            />
            <span className="text-text-muted text-[10px]">
              How the value column's rows become one number
            </span>
          </div>

          {/* Font & Color */}
          <div className="grid grid-cols-2 gap-3">
            <FontOption
              label="Value Font"
              value={options.statFontFamily || options.fontFamily || ''}
              onChange={font => {
                opt('statFontFamily', font);
                opt('fontFamily', font);
              }}
            />
            <div className="flex flex-col">
              <ColorOption
                label={
                  options.statColorMode === 'value' || options.statColorMode === 'threshold'
                    ? 'Value Color (Threshold Active)'
                    : 'Value Color'
                }
                value={options.textColor || ''}
                onChange={c => opt('textColor', c)}
              />
              {(options.statColorMode === 'value' || options.statColorMode === 'threshold') && (
                <span className="text-warning mt-0.5 text-[9px] leading-tight">
                  Threshold steps in Color mode currently drive the value color.
                </span>
              )}
            </div>
          </div>

          {/* Font Size */}
          <FontSizeOption
            label="Value Font Size (px)"
            value={options.statFontSize ?? 32}
            onChange={size => opt('statFontSize', size)}
          />

          {/* Text Format (B, I, Align Left/Center/Right) */}
          <TextFormatOption
            label="Value Format & Alignment"
            bold={options.statValueBold !== false}
            italic={!!options.statValueItalic}
            alignment={options.statTextAlignment || 'left'}
            onToggleBold={() =>
              opt('statValueBold', options.statValueBold === false ? true : false)
            }
            onToggleItalic={() => opt('statValueItalic', !options.statValueItalic)}
            onAlignmentChange={align => opt('statTextAlignment', align)}
          />

          {/* Prefix & Suffix */}
          {(() => {
            const raw =
              options.statSuffix !== undefined ? options.statSuffix : unit || options.unit;
            const currentSuffix = !raw || raw === 'none' ? '' : raw;
            return (
              <PrefixSuffixOption
                prefix={options.statPrefix || ''}
                suffix={currentSuffix}
                onPrefixChange={prefix => opt('statPrefix', prefix)}
                onSuffixChange={suffix => {
                  opt('statSuffix', suffix);
                  opt('unit', suffix);
                  if (setUnit) setUnit(suffix);
                }}
              />
            );
          })()}

          {/* Value Formatting Type & Decimals */}
          <div className="border-border-subtle grid grid-cols-2 gap-2 border-t pt-2">
            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] font-medium uppercase">
                Value Format
              </label>
              <Combobox
                options={[
                  { value: 'number', label: 'Number' },
                  { value: 'currency', label: 'Currency ($)' },
                  { value: 'percent', label: 'Percentage (%)' },
                  { value: 'datetime', label: 'Date / Time' },
                  { value: 'duration', label: 'Duration' },
                  { value: 'bytes', label: 'Bytes / Data size' }
                ]}
                value={options.statValueFormat || 'number'}
                onChange={val =>
                  opt('statValueFormat', val as DashboardWidgetOptions['statValueFormat'])
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-text-muted text-[10px] font-medium uppercase">Decimals</label>
              <Combobox
                options={[
                  { value: '-1', label: 'Auto' },
                  { value: '0', label: '0 (Integer)' },
                  { value: '1', label: '1 (0.0)' },
                  { value: '2', label: '2 (0.00)' },
                  { value: '3', label: '3 (0.000)' },
                  { value: '4', label: '4 (0.0000)' }
                ]}
                value={options.statDecimals !== undefined ? String(options.statDecimals) : '-1'}
                onChange={val => {
                  const num = parseInt(val);
                  opt('statDecimals', num < 0 ? undefined : num);
                }}
              />
            </div>
          </div>

          {/* Subtitle / Description Section */}
          <div className="border-border-subtle flex flex-col gap-3 border-t pt-2">
            <Input
              label="Subtitle / Description"
              placeholder="Optional description text..."
              value={options.statSubtitle || ''}
              onChange={e => opt('statSubtitle', e.target.value)}
            />

            {options.statSubtitle && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <FontOption
                    label="Subtitle Font"
                    value={options.statSubtitleFontFamily || ''}
                    onChange={font => opt('statSubtitleFontFamily', font)}
                  />
                  <ColorOption
                    label="Subtitle Color"
                    value={options.statSubtitleColor || ''}
                    onChange={c => opt('statSubtitleColor', c)}
                  />
                </div>

                <FontSizeOption
                  label="Subtitle Font Size (px)"
                  value={options.statSubtitleFontSize ?? 11}
                  onChange={size => opt('statSubtitleFontSize', size)}
                  min={9}
                  max={48}
                />

                <TextFormatOption
                  label="Subtitle Format & Alignment"
                  bold={!!options.statSubtitleBold}
                  italic={!!options.statSubtitleItalic}
                  alignment={options.statSubtitleAlignment || 'left'}
                  onToggleBold={() => opt('statSubtitleBold', !options.statSubtitleBold)}
                  onToggleItalic={() => opt('statSubtitleItalic', !options.statSubtitleItalic)}
                  onAlignmentChange={align => opt('statSubtitleAlignment', align)}
                />
              </>
            )}
          </div>
        </div>
      </AccordionSection>

      {/* ── 3. Color Mode (Value / Background / Threshold) ── */}
      <AccordionSection
        title="Color mode"
        isOpen={openAccordions.colorMode !== false}
        onToggle={() => toggleAccordion('colorMode')}
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] font-medium uppercase">
              Color driven by
            </label>
            <Combobox
              options={[
                { value: 'none', label: 'None (use Value Color above)' },
                { value: 'value', label: 'Value text — colored by threshold' },
                { value: 'background', label: 'Background — colored by threshold' }
              ]}
              value={options.statColorMode || 'none'}
              onChange={val => opt('statColorMode', val as DashboardWidgetOptions['statColorMode'])}
            />
          </div>

          {(options.statColorMode === 'value' || options.statColorMode === 'background') && (
            <ThresholdStepsEditor
              mode={thresholdMode}
              setMode={setThresholdMode}
              steps={thresholdSteps}
              setSteps={setThresholdSteps}
            />
          )}
        </div>
      </AccordionSection>

      {/* ── 4. Delta Indicator (vs previous row) ── */}
      <AccordionSection
        title="Delta indicator"
        isOpen={openAccordions.delta !== false}
        onToggle={() => toggleAccordion('delta')}
      >
        <div className="flex flex-col gap-3">
          <Checkbox
            checked={!!options.statShowDelta}
            onChange={e => opt('statShowDelta', e.target.checked)}
            label="Show delta vs previous row"
          />

          {options.statShowDelta && (
            <>
              <div className="flex flex-col gap-1">
                <label className="text-text-muted text-[10px] font-medium uppercase">
                  Delta format
                </label>
                <Combobox
                  options={[
                    { value: 'percent', label: 'Percent' },
                    { value: 'absolute', label: 'Absolute' },
                    { value: 'both', label: 'Both' }
                  ]}
                  value={options.statDeltaMode || 'percent'}
                  onChange={val =>
                    opt('statDeltaMode', val as DashboardWidgetOptions['statDeltaMode'])
                  }
                />
              </div>

              <Checkbox
                checked={!!options.statDeltaInvert}
                onChange={e => opt('statDeltaInvert', e.target.checked)}
                label="Invert colors (increase = bad)"
              />

              <Input
                label="Delta label"
                placeholder="vs previous"
                value={options.statDeltaLabel || ''}
                onChange={e => opt('statDeltaLabel', e.target.value)}
              />
            </>
          )}
        </div>
      </AccordionSection>

      {/* ── 5. Sparkline ── */}
      <AccordionSection
        title="Sparkline"
        isOpen={openAccordions.sparkline !== false}
        onToggle={() => toggleAccordion('sparkline')}
      >
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] font-medium uppercase">
            Sparkline style
          </label>
          <Combobox
            options={[
              { value: 'none', label: 'None' },
              { value: 'line', label: 'Line' },
              { value: 'area', label: 'Area' },
              { value: 'bar', label: 'Bar' }
            ]}
            value={options.sparklineMode || 'none'}
            onChange={val =>
              opt(
                'sparklineMode',
                val === 'none' ? undefined : (val as DashboardWidgetOptions['sparklineMode'])
              )
            }
          />
        </div>
      </AccordionSection>
    </div>
  );
}
