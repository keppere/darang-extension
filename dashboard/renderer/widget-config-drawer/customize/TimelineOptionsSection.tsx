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

/** A share from 10 to 100 %, typed as a percent and stored as 0.1 to 1. */
function percentInput(value: number | undefined, fallback: number): string {
  return String(Math.round((value ?? fallback) * 100));
}

function percentValue(text: string): number | undefined {
  const n = parseInt(text);
  return isNaN(n) ? undefined : Math.max(10, Math.min(100, n)) / 100;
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
        <Input
          label="Row height (%)"
          type="number"
          min="10"
          max="100"
          value={percentInput(options.timelineRowHeight, 0.9)}
          onChange={e => opt('timelineRowHeight', percentValue(e.target.value))}
        />
        {!isTimeline && (
          <Input
            label="Column width (%)"
            type="number"
            min="10"
            max="100"
            value={percentInput(options.statusColumnWidth, 0.9)}
            onChange={e => opt('statusColumnWidth', percentValue(e.target.value))}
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
