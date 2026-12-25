import { useState } from 'react';
import type { ThresholdStep } from '@shared/types/query.types';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Combobox } from '@host/renderer/ui';
import { resolveCssColorHex } from '@host/renderer/themeColors';
import { sortedThresholdSteps } from '@ext/dashboard/renderer/utils/fieldDisplay';
import { DraftNumberInput } from './DraftNumberInput';

interface ThresholdStepsEditorProps {
  mode: 'absolute' | 'percentage';
  setMode: (m: 'absolute' | 'percentage') => void;
  steps: ThresholdStep[];
  setSteps: (steps: ThresholdStep[]) => void;
}

/** Colors a new step takes, in turn. */
const NEW_STEP_COLORS = [
  'var(--color-warning)',
  'var(--color-error)',
  'var(--color-accent)',
  'var(--color-success)'
];

/**
 * Threshold steps: a base color for everything below the first step, then a color from each value up.
 * Any step but the base can be removed, and a new one goes above the highest.
 *
 * Rows are listed in ascending order, but keep their places while the focus is in the list: "150" typed over 80 is 1 and
 * 15 on the way, and a row that moved then would take the field away from under the cursor. A row stands for the step's
 * place in `steps`, which an edit leaves alone, so it writes to its own step wherever it is shown. Whoever reads the
 * steps sorts them.
 */
export function ThresholdStepsEditor({
  mode,
  setMode,
  steps,
  setSteps
}: ThresholdStepsEditorProps) {
  const sorted = sortedThresholdSteps(steps);
  const sortedOrder = sorted.map(s => steps.indexOf(s));
  /** The order of the rows, as places in `steps`, while the focus is in the list. */
  const [heldOrder, setHeldOrder] = useState<number[]>();
  const order = heldOrder?.length === steps.length ? heldOrder : sortedOrder;
  const hasBase = sorted.some(s => s.value === null);

  const update = (index: number, patch: Partial<ThresholdStep>) =>
    setSteps(steps.map((x, i) => (i === index ? { ...x, ...patch } : x)));

  const removeStep = (index: number) => {
    setHeldOrder(undefined);
    setSteps(steps.filter((_, i) => i !== index));
  };

  const addStep = () => {
    const values = sorted.map(s => s.value).filter((v): v is number => v !== null);
    const next = values.length > 0 ? Math.max(...values) + 10 : 80;
    const color = NEW_STEP_COLORS[values.length % NEW_STEP_COLORS.length];
    const base: ThresholdStep[] = hasBase ? [] : [{ value: null, color: 'var(--color-success)' }];
    setHeldOrder(undefined);
    setSteps(sortedThresholdSteps([...base, ...sorted, { value: next, color }]));
  };

  return (
    <div className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-text-secondary text-xs font-semibold">Threshold steps</span>
        <Combobox
          options={[
            { value: 'absolute', label: 'Absolute' },
            { value: 'percentage', label: 'Percent' }
          ]}
          value={mode}
          onChange={val => setMode(val as 'absolute' | 'percentage')}
        />
      </div>

      <div
        className="flex flex-col gap-2"
        onFocus={() => setHeldOrder(order)}
        onBlur={e => {
          if (!e.currentTarget.contains(e.relatedTarget)) setHeldOrder(undefined);
        }}
      >
        {order.map(sIdx => {
          const step = steps[sIdx];
          const hexColor = resolveCssColorHex(step.color || 'var(--color-accent)');
          return (
            <div key={sIdx} className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  aria-label={step.value === null ? 'Base color' : `Color from ${step.value}`}
                  value={hexColor.startsWith('#') && hexColor.length === 7 ? hexColor : '#4f8cff'}
                  onChange={e => update(sIdx, { color: e.target.value })}
                  className="h-5 w-6 cursor-pointer rounded border-none bg-transparent"
                />
                <span className="text-text-muted text-[10px]">
                  {step.value === null ? 'Base' : mode === 'percentage' ? '≥ (%)' : '≥'}
                </span>
              </div>
              {step.value !== null && (
                <div className="flex items-center gap-1">
                  <DraftNumberInput
                    aria-label="Step value"
                    value={String(step.value)}
                    onType={text => {
                      const val = parseFloat(text);
                      if (Number.isFinite(val)) update(sIdx, { value: val });
                    }}
                    className="h-6! w-20! py-0.5! text-[11px]!"
                  />
                  <Button
                    type="button"
                    variant="icon"
                    size="sm"
                    className="h-6! w-6!"
                    title="Remove step"
                    aria-label="Remove step"
                    icon={<Trash2 size={12} />}
                    onClick={() => removeStep(sIdx)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={addStep}
        className="text-accent h-6! justify-start! px-1! text-[11px]!"
      >
        <Plus size={12} className="mr-1" />
        Add threshold
      </Button>
    </div>
  );
}
