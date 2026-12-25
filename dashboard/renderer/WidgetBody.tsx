import type { DashboardWidget } from '@shared/types/query.types';
import { MissingWidgetSource, useWidgetSources } from '@host/renderer/widgetSources';
import { ChartRenderer } from './ChartRenderer';

export interface WidgetBodyProps {
  widget: DashboardWidget;
  theme: 'dark' | 'light';
}

/** A widget's chart, or why there is none. */
export function WidgetBody({ widget, theme }: WidgetBodyProps) {
  const sources = useWidgetSources();
  const kind = widget.source?.kind;
  if (kind !== undefined && !sources.some(source => source.id === kind)) {
    return <MissingWidgetSource kind={String(kind)} />;
  }
  if (widget.error) {
    return (
      <div
        data-testid="widget-error"
        className="text-error bg-error/5 border-border m-2 h-[calc(100%-16px)] overflow-auto rounded border p-2 font-mono text-[10px]"
      >
        {widget.error}
      </div>
    );
  }
  return <ChartRenderer widget={widget} theme={theme} isRunning={widget.isRunning} />;
}
