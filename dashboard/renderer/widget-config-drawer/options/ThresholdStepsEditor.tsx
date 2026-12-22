import type { ThresholdStep } from '@shared/types/query.types';
import { Combobox, Input } from '@host/renderer/ui';
import { resolveCssColorHex } from '@host/renderer/themeColors';

interface ThresholdStepsEditorProps {
  mode: 'absolute' | 'percentage';
  setMode: (m: 'absolute' | 'percentage') => void;
  steps: ThresholdStep[];
  setSteps: (steps: ThresholdStep[]) => void;
}

export function ThresholdStepsEditor({
  mode,
  setMode,
  steps,
  setSteps
}: ThresholdStepsEditorProps) {
  return (
    <div className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-text-secondary text-xs font-semibold">Threshold steps</span>
        <Combobox
          options={[
            { value: 'absolute', label: 'Abs' },
            { value: 'percentage', label: '%' }
          ]}
          value={mode}
          onChange={val => setMode(val as 'absolute' | 'percentage')}
        />
      </div>

      {steps.map((step, sIdx) => {
        const hexColor = resolveCssColorHex(step.color || 'var(--color-accent)');
        return (
          <div key={sIdx} className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                value={hexColor.startsWith('#') && hexColor.length === 7 ? hexColor : '#4f8cff'}
                onChange={e =>
                  setSteps(steps.map((x, i) => (i === sIdx ? { ...x, color: e.target.value } : x)))
                }
                className="h-5 w-6 cursor-pointer rounded border-none bg-transparent"
              />
              <span className="text-text-muted text-[10px]">
                {step.value === null ? 'Base' : `≥ ${step.value}`}
              </span>
            </div>
            {step.value !== null && (
              <Input
                type="number"
                value={String(step.value)}
                onChange={e => {
                  const val = parseFloat(e.target.value);
                  setSteps(
                    steps.map((x, i) => (i === sIdx ? { ...x, value: isNaN(val) ? 0 : val } : x))
                  );
                }}
                className="h-6! w-20! py-0.5! text-[11px]!"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
