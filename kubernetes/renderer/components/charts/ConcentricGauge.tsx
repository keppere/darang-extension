import { buildGaugeOption } from './options';
import { KubeChart } from './KubeChart';
import type { ConcentricGaugeProps } from './types';

export function ConcentricGauge(props: ConcentricGaugeProps) {
  const { rings, height = 180, emptyText = 'Collecting data...', className } = props;

  if (!rings || rings.length === 0) {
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

  const option = buildGaugeOption(props);
  return <KubeChart option={option} height={height} className={className} />;
}
