import type { DashboardWidgetType, DashboardWidgetOutput } from '@shared/types/query.types';
import { detectWidgetType } from '@ext/dashboard/renderer/utils/dashboard';
import { Button } from '@host/renderer/ui';
import { ChartTypePicker } from '@ext/dashboard/renderer/picker/ChartTypePicker';
import { Sparkles } from 'lucide-react';

interface ChartTypeOptionProps {
  type: DashboardWidgetType;
  setType: (t: DashboardWidgetType) => void;
  output?: DashboardWidgetOutput | null;
}

export function ChartTypeOption({ type, setType, output }: ChartTypeOptionProps) {
  const handleAutoDetect = () => {
    const detected = detectWidgetType(output || null);
    setType(detected);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-end">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleAutoDetect}
          className="text-accent hover:text-accent hover:bg-accent/10 h-6! px-2! text-[11px]! font-medium!"
        >
          <Sparkles size={12} className="mr-1" />
          Auto detect
        </Button>
      </div>

      <ChartTypePicker value={type} onChange={setType} />
    </div>
  );
}
