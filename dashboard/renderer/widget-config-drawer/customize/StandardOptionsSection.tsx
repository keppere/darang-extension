import { Combobox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface StandardOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  unit: string;
  setUnit: (u: string) => void;
  unitOptions: { value: string; label: string }[];
  decimals: number;
  setDecimals: (d: number) => void;
  /** Min/max are offered where they mean something (percentage thresholds, color scales). */
  showBounds: boolean;
  minBound: string;
  setMinBound: (v: string) => void;
  maxBound: string;
  setMaxBound: (v: string) => void;
}

/**
 * Standard options for charts without a value axis (gauges, pies, timelines): how numbers are written and,
 * where it matters, the range that percentage thresholds are measured against.
 */
export function StandardOptionsSection({
  isOpen,
  onToggle,
  unit,
  setUnit,
  unitOptions,
  decimals,
  setDecimals,
  showBounds,
  minBound,
  setMinBound,
  maxBound,
  setMaxBound
}: StandardOptionsSectionProps) {
  return (
    <AccordionSection title="Standard options" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Unit</label>
        <Combobox options={unitOptions} value={unit} onChange={setUnit} />
      </div>

      <Input
        label="Decimals"
        type="number"
        min="0"
        max="10"
        value={String(decimals)}
        onChange={e => {
          const n = parseInt(e.target.value);
          setDecimals(isNaN(n) ? 0 : Math.max(0, Math.min(10, n)));
        }}
      />

      {showBounds && (
        <div className="grid grid-cols-2 gap-2">
          <Input
            label="Min"
            type="number"
            value={minBound}
            onChange={e => setMinBound(e.target.value)}
            placeholder="From data"
          />
          <Input
            label="Max"
            type="number"
            value={maxBound}
            onChange={e => setMaxBound(e.target.value)}
            placeholder="From data"
          />
        </div>
      )}
    </AccordionSection>
  );
}
