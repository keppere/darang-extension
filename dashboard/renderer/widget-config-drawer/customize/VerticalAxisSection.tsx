import type { DashboardWidgetOptions, ThresholdStep } from '@shared/types/query.types';
import { Combobox, Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { ThresholdStepsEditor } from '../options';

interface VerticalAxisSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  unit: string;
  setUnit: (u: string) => void;
  unitOptions: { value: string; label: string }[];
  decimals: number;
  setDecimals: (d: number) => void;
  minBound: string;
  setMinBound: (v: string) => void;
  maxBound: string;
  setMaxBound: (v: string) => void;
  thresholdMode: 'absolute' | 'percentage';
  setThresholdMode: (m: 'absolute' | 'percentage') => void;
  thresholdSteps: ThresholdStep[];
  setThresholdSteps: (steps: ThresholdStep[]) => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function VerticalAxisSection({
  isOpen,
  onToggle,
  unit,
  setUnit,
  unitOptions,
  decimals,
  setDecimals,
  minBound,
  setMinBound,
  maxBound,
  setMaxBound,
  thresholdMode,
  setThresholdMode,
  thresholdSteps,
  setThresholdSteps,
  options,
  setOptions
}: VerticalAxisSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Vertical axis" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-1">
        <label className="text-text-muted text-[10px] uppercase">Unit formatter</label>
        <Combobox options={unitOptions} value={unit} onChange={setUnit} />
      </div>

      <Checkbox
        checked={!!options.logScale}
        onChange={e => opt('logScale', e.target.checked)}
        label="Logarithmic scale"
      />

      <Checkbox
        checked={!!options.vAxisInvert}
        onChange={e => opt('vAxisInvert', e.target.checked)}
        label="Reverse axis direction"
      />

      <Input
        label="Decimal precision"
        type="number"
        value={String(decimals)}
        onChange={e => setDecimals(parseInt(e.target.value) || 0)}
        placeholder="2"
      />

      <div className="grid grid-cols-2 gap-2">
        <Input
          label="Min boundary"
          type="number"
          value={minBound}
          onChange={e => setMinBound(e.target.value)}
          placeholder="Auto"
        />
        <Input
          label="Max boundary"
          type="number"
          value={maxBound}
          onChange={e => setMaxBound(e.target.value)}
          placeholder="Auto"
        />
      </div>

      {/* Threshold steps */}
      <ThresholdStepsEditor
        mode={thresholdMode}
        setMode={setThresholdMode}
        steps={thresholdSteps}
        setSteps={setThresholdSteps}
      />
    </AccordionSection>
  );
}
