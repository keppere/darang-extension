import type { DashboardWidgetOptions, ThresholdStep } from '@shared/types/query.types';
import { Combobox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { ThresholdStepsEditor } from '../options';

interface ThresholdsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  thresholdMode: 'absolute' | 'percentage';
  setThresholdMode: (m: 'absolute' | 'percentage') => void;
  thresholdSteps: ThresholdStep[];
  setThresholdSteps: (steps: ThresholdStep[]) => void;
  /** Axis charts can draw the steps as lines or regions. */
  offersDisplay: boolean;
  /** What the steps color on this chart, said under the editor. */
  usage?: string;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function ThresholdsSection({
  isOpen,
  onToggle,
  thresholdMode,
  setThresholdMode,
  thresholdSteps,
  setThresholdSteps,
  offersDisplay,
  usage,
  options,
  setOptions
}: ThresholdsSectionProps) {
  return (
    <AccordionSection title="Thresholds" isOpen={isOpen} onToggle={onToggle}>
      <ThresholdStepsEditor
        mode={thresholdMode}
        setMode={setThresholdMode}
        steps={thresholdSteps}
        setSteps={setThresholdSteps}
      />
      {usage && <p className="text-text-muted text-[11px]">{usage}</p>}

      {offersDisplay && (
        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Show thresholds</label>
          <Combobox
            options={[
              { value: 'off', label: 'Off' },
              { value: 'line', label: 'As lines' },
              { value: 'dashed', label: 'As lines (dashed)' },
              { value: 'area', label: 'As filled regions' },
              { value: 'line+area', label: 'As lines and filled regions' }
            ]}
            value={options.thresholdsStyle ?? 'off'}
            onChange={val =>
              setOptions({
                ...options,
                thresholdsStyle:
                  val === 'off' ? undefined : (val as DashboardWidgetOptions['thresholdsStyle'])
              })
            }
          />
        </div>
      )}
    </AccordionSection>
  );
}
