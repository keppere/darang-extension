import { useState } from 'react';
import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox, Combobox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface TimelineOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  type: 'statetimeline' | 'statushistory';
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

/**
 * A share from 10 to 100 %, typed as a percent and stored as 0.1 to 1. The text stays as typed and is only clamped when
 * the field loses focus, so "50" can be typed through "5" (the chart clamps whatever is stored meanwhile).
 */
function PercentInput({
  label,
  value,
  fallback,
  onChange
}: {
  label: string;
  value: number | undefined;
  fallback: number;
  onChange: (share: number | undefined) => void;
}) {
  const [text, setText] = useState(String(Math.round((value ?? fallback) * 100)));
  return (
    <Input
      label={label}
      type="number"
      min="10"
      max="100"
      value={text}
      onChange={e => {
        setText(e.target.value);
        const n = parseInt(e.target.value);
        onChange(isNaN(n) ? undefined : n / 100);
      }}
      onBlur={() => {
        const n = parseInt(text);
        if (isNaN(n)) {
          // An emptied field goes back to the default.
          setText(String(Math.round(fallback * 100)));
          onChange(undefined);
          return;
        }
        const pct = Math.max(10, Math.min(100, n));
        setText(String(pct));
        onChange(pct / 100);
      }}
    />
  );
}

/** Options of the state timeline and status history charts. */
export function TimelineOptionsSection({
  isOpen,
  onToggle,
  type,
  options,
  setOptions
}: TimelineOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });
  const isTimeline = type === 'statetimeline';

  return (
    <AccordionSection
      title={isTimeline ? 'State timeline' : 'Status history'}
      isOpen={isOpen}
      onToggle={onToggle}
    >
      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Show values</label>
        <Combobox
          options={[
            { value: 'auto', label: 'When they fit' },
            { value: 'always', label: 'Always' },
            { value: 'never', label: 'Never' }
          ]}
          value={options.timelineShowValues ?? 'auto'}
          onChange={val =>
            opt('timelineShowValues', val as DashboardWidgetOptions['timelineShowValues'])
          }
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Color values by</label>
        <Combobox
          options={[
            { value: 'palette', label: 'Palette (one color per value)' },
            { value: 'thresholds', label: 'Threshold steps (numbers)' }
          ]}
          value={options.timelineColorMode ?? 'palette'}
          onChange={val =>
            opt('timelineColorMode', val as DashboardWidgetOptions['timelineColorMode'])
          }
        />
        <span className="text-text-muted text-[10px]">
          Value mappings with a color win over both.
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <PercentInput
          label="Row height (%)"
          value={options.timelineRowHeight}
          fallback={0.9}
          onChange={v => opt('timelineRowHeight', v)}
        />
        {!isTimeline && (
          <PercentInput
            label="Column width (%)"
            value={options.statusColumnWidth}
            fallback={0.9}
            onChange={v => opt('statusColumnWidth', v)}
          />
        )}
      </div>

      {isTimeline && (
        <Checkbox
          checked={options.timelineMergeValues !== false}
          onChange={e => opt('timelineMergeValues', e.target.checked ? undefined : false)}
          label="Merge equal consecutive values"
        />
      )}
    </AccordionSection>
  );
}
