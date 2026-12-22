import { buildStackedOption } from './options';
import { KubeChart } from './KubeChart';
import type { StackedAreaChartProps } from './types';

export function StackedAreaChart(props: StackedAreaChartProps) {
  const { times, height = 160, emptyText = 'Collecting data...', className } = props;

  if (!times || times.length < 2) {
    return (
      <div
        className={`text-text-muted flex items-center justify-center font-mono text-xs select-none ${className ?? ''}`}
        style={{
          width: '100%',
          height: typeof height === 'number' ? `${height}px` : height
        }}
      >
        {emptyText}
      </div>
    );
  }

  const option = buildStackedOption(props);
  return <KubeChart option={option} height={height} className={className} />;
}
