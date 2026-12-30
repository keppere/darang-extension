import { ConcentricGauge } from '../charts/ConcentricGauge';
import type { GaugeRing } from '../charts/types';
import { formatCpu, formatMemory } from '@ext/kubernetes/shared/kubeQuantity';

export interface OverviewGaugesProps {
  cpu: {
    usageMilli?: number;
    requestsMilli?: number;
    limitsMilli?: number;
    allocatableMilli?: number;
    capacityMilli?: number;
    hasMore?: boolean;
  };
  memory: {
    usageBytes?: number;
    requestsBytes?: number;
    limitsBytes?: number;
    allocatableBytes?: number;
    capacityBytes?: number;
    hasMore?: boolean;
  };
  pods: {
    running?: number;
    scheduled?: number;
    allocatable?: number;
    capacity?: number;
  };
  error?: string;
  /** No reading will come: metrics are not installed, or not allowed. */
  isWithoutMetrics?: boolean;
}

interface LegendItem {
  name: string;
  value: string;
  color?: string;
}

function toGaugeCores(milli: number): number {
  const cores = milli / 1000;
  return Number(cores.toFixed(cores < 1 ? 3 : 2));
}

function toGaugeGiB(bytes: number): number {
  const gib = bytes / 1024 ** 3;
  return Number(gib.toFixed(gib < 1 ? 3 : 2));
}

function GaugeCard({
  title,
  unit,
  total,
  rings,
  centre,
  legend,
  error,
  emptyText
}: {
  title: string;
  unit: string;
  total: number;
  rings: GaugeRing[];
  centre?: string;
  legend: LegendItem[];
  error?: string;
  emptyText?: string;
}) {
  return (
    <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
      <div className="text-text-primary mb-1 text-xs font-semibold">{title}</div>
      {error ? (
        <div className="text-text-muted flex h-40 items-center justify-center text-xs italic">
          {error}
        </div>
      ) : (
        <ConcentricGauge
          title={title}
          unit={unit}
          total={total}
          rings={rings}
          centre={centre}
          showLegend={false}
          emptyText={emptyText}
          height={150}
        />
      )}
      <div className="border-border-subtle mt-2 grid grid-cols-[repeat(auto-fit,minmax(118px,1fr))] gap-x-3 gap-y-1 border-t pt-2 text-[11px]">
        {legend.map(item => (
          <div key={item.name} className="flex items-center justify-between gap-1">
            <span className="text-text-muted flex items-center gap-1.5 truncate">
              {item.color && (
                <span
                  className="inline-block size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
              )}
              {item.name}
            </span>
            <span className="text-text-primary shrink-0 font-mono font-medium">{item.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function OverviewGauges({
  cpu,
  memory,
  pods,
  error,
  isWithoutMetrics
}: OverviewGaugesProps) {
  const emptyText = isWithoutMetrics ? 'Not available' : undefined;
  // CPU in cores (milli / 1000)
  const cpuAllocatable = cpu.allocatableMilli ?? 0;
  const cpuCapacity = cpu.capacityMilli ?? 0;
  const cpuTotalMilli = cpuAllocatable || cpuCapacity;
  const cpuTotalCores = toGaugeCores(cpuTotalMilli);

  const cpuRings: GaugeRing[] = [];
  if (cpu.usageMilli !== undefined && cpu.usageMilli > 0) {
    cpuRings.push({
      name: 'Usage',
      value: toGaugeCores(cpu.usageMilli),
      color: 'var(--color-accent)'
    });
  }
  if (cpu.requestsMilli !== undefined && cpu.requestsMilli > 0) {
    cpuRings.push({
      name: 'Requests',
      value: toGaugeCores(cpu.requestsMilli),
      color: 'var(--color-ai)'
    });
  }
  if (cpu.limitsMilli !== undefined && cpu.limitsMilli > 0) {
    cpuRings.push({
      name: 'Limits',
      value: toGaugeCores(cpu.limitsMilli),
      color: 'var(--color-warning)'
    });
  }

  const cpuCentre =
    cpu.usageMilli !== undefined && cpuTotalMilli > 0
      ? `${Math.round((cpu.usageMilli / cpuTotalMilli) * 100)}%`
      : cpu.requestsMilli !== undefined && cpuTotalMilli > 0
        ? `${Math.round((cpu.requestsMilli / cpuTotalMilli) * 100)}%`
        : undefined;

  const cpuLegend: LegendItem[] = [
    {
      name: 'Usage',
      value: cpu.usageMilli !== undefined ? formatCpu(cpu.usageMilli) : '—',
      color: 'var(--color-accent)'
    },
    {
      name: 'Requests',
      value:
        (cpu.hasMore ? '≥ ' : '') +
        (cpu.requestsMilli !== undefined ? formatCpu(cpu.requestsMilli) : '—'),
      color: 'var(--color-ai)'
    },
    {
      name: 'Limits',
      value:
        (cpu.hasMore ? '≥ ' : '') +
        (cpu.limitsMilli !== undefined ? formatCpu(cpu.limitsMilli) : '—'),
      color: 'var(--color-warning)'
    },
    {
      name: 'Allocatable',
      value: cpu.allocatableMilli !== undefined ? formatCpu(cpu.allocatableMilli) : '—'
    },
    {
      name: 'Capacity',
      value: cpu.capacityMilli !== undefined ? formatCpu(cpu.capacityMilli) : '—'
    }
  ];

  // Memory in GiB (bytes / 2^30)
  const memAllocatable = memory.allocatableBytes ?? 0;
  const memCapacity = memory.capacityBytes ?? 0;
  const memTotalBytes = memAllocatable || memCapacity;
  const memTotalGib = toGaugeGiB(memTotalBytes);

  const memRings: GaugeRing[] = [];
  if (memory.usageBytes !== undefined && memory.usageBytes > 0) {
    memRings.push({
      name: 'Usage',
      value: toGaugeGiB(memory.usageBytes),
      color: 'var(--color-accent)'
    });
  }
  if (memory.requestsBytes !== undefined && memory.requestsBytes > 0) {
    memRings.push({
      name: 'Requests',
      value: toGaugeGiB(memory.requestsBytes),
      color: 'var(--color-ai)'
    });
  }
  if (memory.limitsBytes !== undefined && memory.limitsBytes > 0) {
    memRings.push({
      name: 'Limits',
      value: toGaugeGiB(memory.limitsBytes),
      color: 'var(--color-warning)'
    });
  }

  const memCentre =
    memory.usageBytes !== undefined && memTotalBytes > 0
      ? `${Math.round((memory.usageBytes / memTotalBytes) * 100)}%`
      : memory.requestsBytes !== undefined && memTotalBytes > 0
        ? `${Math.round((memory.requestsBytes / memTotalBytes) * 100)}%`
        : undefined;

  const memLegend: LegendItem[] = [
    {
      name: 'Usage',
      value: memory.usageBytes !== undefined ? formatMemory(memory.usageBytes) : '—',
      color: 'var(--color-accent)'
    },
    {
      name: 'Requests',
      value:
        (memory.hasMore ? '≥ ' : '') +
        (memory.requestsBytes !== undefined ? formatMemory(memory.requestsBytes) : '—'),
      color: 'var(--color-ai)'
    },
    {
      name: 'Limits',
      value:
        (memory.hasMore ? '≥ ' : '') +
        (memory.limitsBytes !== undefined ? formatMemory(memory.limitsBytes) : '—'),
      color: 'var(--color-warning)'
    },
    {
      name: 'Allocatable',
      value: memory.allocatableBytes !== undefined ? formatMemory(memory.allocatableBytes) : '—'
    },
    {
      name: 'Capacity',
      value: memory.capacityBytes !== undefined ? formatMemory(memory.capacityBytes) : '—'
    }
  ];

  // Pods
  const podsAllocatable = pods.allocatable ?? 0;
  const podsCapacity = pods.capacity ?? 0;
  const podsTotal = podsAllocatable || podsCapacity;

  const podsRings: GaugeRing[] = [];
  if (pods.running !== undefined && pods.running > 0) {
    podsRings.push({ name: 'Running', value: pods.running, color: 'var(--color-accent)' });
  }
  if (pods.scheduled !== undefined && pods.scheduled > 0) {
    podsRings.push({ name: 'Scheduled', value: pods.scheduled, color: 'var(--color-success)' });
  }

  const podsCentre =
    podsTotal > 0 && pods.scheduled !== undefined
      ? `${Math.round((pods.scheduled / podsTotal) * 100)}%`
      : undefined;

  const podsLegend: LegendItem[] = [
    {
      name: 'Running',
      value: pods.running !== undefined ? String(pods.running) : '—',
      color: 'var(--color-accent)'
    },
    {
      name: 'Scheduled',
      value: pods.scheduled !== undefined ? String(pods.scheduled) : '—',
      color: 'var(--color-success)'
    },
    {
      name: 'Allocatable',
      value: pods.allocatable !== undefined ? String(pods.allocatable) : '—'
    },
    {
      name: 'Capacity',
      value: pods.capacity !== undefined ? String(pods.capacity) : '—'
    }
  ];

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      <GaugeCard
        title="CPU"
        unit="cores"
        total={cpuTotalCores}
        rings={cpuRings}
        centre={cpuCentre}
        legend={cpuLegend}
        error={error}
        emptyText={emptyText}
      />
      <GaugeCard
        title="Memory"
        unit="GiB"
        total={memTotalGib}
        rings={memRings}
        centre={memCentre}
        legend={memLegend}
        error={error}
        emptyText={emptyText}
      />
      <GaugeCard
        title="Pods"
        unit="pods"
        total={podsTotal}
        rings={podsRings}
        centre={podsCentre}
        legend={podsLegend}
        error={error}
        emptyText={podsTotal > 0 ? 'No pods' : emptyText}
      />
    </div>
  );
}
