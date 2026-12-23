import { buildDonutOption } from './options';
import { KubeChart } from './KubeChart';
import type { DonutProps } from './types';

export function Donut(props: DonutProps) {
  const { slices, height = 180, emptyText = 'Collecting data...', className } = props;
  const nonZero = (slices || []).filter(s => s.value > 0);

  if (nonZero.length === 0) {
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

  const option = buildDonutOption(props);
  return <KubeChart option={option} height={height} className={className} />;
}
