import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox, Input } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';

interface TreemapOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function TreemapOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions
}: TreemapOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Treemap" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-2">
        <Checkbox
          checked={options.treemapShowLabels !== false}
          onChange={e => opt('treemapShowLabels', e.target.checked)}
          label="Show node labels"
        />

        <Input
          label="Min visible area (px²)"
          type="number"
          min="100"
          max="5000"
          value={String(options.treemapVisibleMin ?? 300)}
          onChange={e => opt('treemapVisibleMin', parseInt(e.target.value) || 300)}
        />

        <Input
          label="Node border width (px)"
          type="number"
          min="0"
          max="8"
          value={String(options.treemapBorderWidth ?? 1)}
          onChange={e => opt('treemapBorderWidth', parseInt(e.target.value) ?? 1)}
        />
      </div>
    </AccordionSection>
  );
}
