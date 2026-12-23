import { LineChart } from '../charts/LineChart';
import type { ChartMarkLine, ChartSeries } from '../charts/types';

export interface OverviewHistoryProps {
  times: number[];
  cpuMilliValues: number[];
  memoryByteValues: number[];
  allocatableCpuMilli?: number;
  allocatableMemoryBytes?: number;
}

export function OverviewHistory({
  times,
  cpuMilliValues,
  memoryByteValues,
  allocatableCpuMilli,
  allocatableMemoryBytes
}: OverviewHistoryProps) {
  // Convert millicores to cores for readable axis and tooltip
  const cpuCoresValues = cpuMilliValues.map(m => Number((m / 1000).toFixed(3)));
  const cpuAllocatableCores =
    allocatableCpuMilli && allocatableCpuMilli > 0
      ? Number((allocatableCpuMilli / 1000).toFixed(3))
      : undefined;

  const cpuSeries: ChartSeries[] = [
    {
      name: 'CPU Usage',
      values: cpuCoresValues,
      color: 'var(--color-accent)'
    }
  ];

  const cpuMarkLines: ChartMarkLine[] = cpuAllocatableCores
    ? [{ name: 'Allocatable', value: cpuAllocatableCores, color: 'var(--color-border)' }]
    : [];

  // Convert bytes to GiB for readable axis and tooltip
  const GiB = 1024 ** 3;
  const memGibValues = memoryByteValues.map(b => Number((b / GiB).toFixed(2)));
  const memAllocatableGib =
    allocatableMemoryBytes && allocatableMemoryBytes > 0
      ? Number((allocatableMemoryBytes / GiB).toFixed(2))
      : undefined;

  const memSeries: ChartSeries[] = [
    {
      name: 'Memory Usage',
      values: memGibValues,
      color: 'var(--color-success)'
    }
  ];

  const memMarkLines: ChartMarkLine[] = memAllocatableGib
    ? [{ name: 'Allocatable', value: memAllocatableGib, color: 'var(--color-border)' }]
    : [];

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-text-primary text-xs font-semibold">CPU Utilization</span>
          {cpuAllocatableCores !== undefined && (
            <span className="text-text-muted text-[10.5px]">
              Allocatable: {cpuAllocatableCores} cores
            </span>
          )}
        </div>
        <LineChart
          times={times}
          series={cpuSeries}
          markLines={cpuMarkLines}
          unit="cores"
          precision={2}
          height={140}
        />
      </div>

      <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-text-primary text-xs font-semibold">Memory Utilization</span>
          {memAllocatableGib !== undefined && (
            <span className="text-text-muted text-[10.5px]">
              Allocatable: {memAllocatableGib} GiB
            </span>
          )}
        </div>
        <LineChart
          times={times}
          series={memSeries}
          markLines={memMarkLines}
          unit="GiB"
          precision={2}
          height={140}
        />
      </div>
    </div>
  );
}
