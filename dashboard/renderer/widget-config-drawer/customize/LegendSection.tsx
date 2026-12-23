import { Checkbox, Combobox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface LegendSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  legendShow: boolean;
  setLegendShow: (s: boolean) => void;
  legendPlacement: 'top' | 'bottom' | 'left' | 'right';
  setLegendPlacement: (p: 'top' | 'bottom' | 'left' | 'right') => void;
  legendMode: 'list' | 'table';
  setLegendMode: (m: 'list' | 'table') => void;
  legendCalcs: ('avg' | 'min' | 'max' | 'sum' | 'last' | 'count')[];
  setLegendCalcs: (c: ('avg' | 'min' | 'max' | 'sum' | 'last' | 'count')[]) => void;
}

export function LegendSection({
  isOpen,
  onToggle,
  legendShow,
  setLegendShow,
  legendPlacement,
  setLegendPlacement,
  legendMode,
  setLegendMode,
  legendCalcs,
  setLegendCalcs
}: LegendSectionProps) {
  return (
    <AccordionSection title="Legend" isOpen={isOpen} onToggle={onToggle}>
      <Checkbox
        checked={legendShow}
        onChange={e => setLegendShow(e.target.checked)}
        label="Show legend"
      />

      {legendShow && (
        <>
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Position</label>
            <Combobox
              options={[
                { value: 'top', label: 'Top' },
                { value: 'bottom', label: 'Bottom' },
                { value: 'left', label: 'Left side' },
                { value: 'right', label: 'Right side' }
              ]}
              value={legendPlacement}
              onChange={val => setLegendPlacement(val as 'top' | 'bottom' | 'left' | 'right')}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Display mode</label>
            <Combobox
              options={[
                { value: 'list', label: 'List' },
                { value: 'table', label: 'Calculated table' }
              ]}
              value={legendMode}
              onChange={val => setLegendMode(val as 'list' | 'table')}
            />
          </div>

          {legendMode === 'table' && (
            <div className="flex flex-col gap-1.5 pt-1">
              <label className="text-text-muted text-[10px] uppercase">Summary values</label>
              <div className="grid grid-cols-2 gap-2">
                {(['avg', 'min', 'max', 'sum', 'last', 'count'] as const).map(calc => (
                  <Checkbox
                    key={calc}
                    checked={legendCalcs.includes(calc)}
                    onChange={e => {
                      if (e.target.checked) {
                        setLegendCalcs([...legendCalcs, calc]);
                      } else {
                        setLegendCalcs(legendCalcs.filter(c => c !== calc));
                      }
                    }}
                    label={calc.toUpperCase()}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </AccordionSection>
  );
}
