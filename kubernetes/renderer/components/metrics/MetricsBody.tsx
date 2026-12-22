import { useMemo } from 'react';
import { ConcentricGauge, LineChart, StackedAreaChart, type GaugeRing } from '../charts';
import { nodeResourceTotals } from '@ext/kubernetes/renderer/metricsPanels';
import { hasData, latestOf, promChart, promStacked } from '@ext/kubernetes/renderer/promSeries';
import type {
  KubeMetricCategory,
  KubePromRangeResult,
  KubePromSeriesKey
} from '@ext/kubernetes/shared/types';

/** The chart of a metrics panel: the same body for a Prometheus result and for metrics-server readings shaped like one (`msSeries.ts`). */
export interface MetricsBodyProps {
  result: KubePromRangeResult | null;
  loading: boolean;
  category: KubeMetricCategory;
  isNode: boolean;
  isMultiPodOrNamespace: boolean;
  object: Record<string, unknown> | null;
}

function formatNumber(val: number, precision: number): string {
  if (precision === 0) {
    return String(Math.round(val));
  }
  return String(Number(val.toFixed(precision)));
}

export function MetricsBody({
  result,
  loading,
  category,
  isNode,
  isMultiPodOrNamespace,
  object
}: MetricsBodyProps) {
  const emptyText =
    loading && (!result || result.times.length === 0)
      ? 'Collecting data...'
      : 'No data for this range';

  const dataAvailable = hasData(result, category);

  // ── Node Body: Gauge beside LineChart ──
  const totals = useMemo(() => (object ? nodeResourceTotals(object) : {}), [object]);

  const allocatable = useMemo(() => {
    if (category === 'cpu') {
      if (totals.cpuAllocatable !== undefined) return totals.cpuAllocatable;
      const promAlloc = latestOf(result, 'cpu.allocatable');
      return promAlloc !== null ? promAlloc : undefined;
    }
    if (category === 'memory') {
      if (totals.memoryAllocatable !== undefined) return totals.memoryAllocatable;
      const promAllocBytes = latestOf(result, 'memory.allocatable');
      return promAllocBytes !== null ? promAllocBytes / (1024 * 1024) : undefined;
    }
    return undefined;
  }, [category, totals, result]);

  const chartAlloc = useMemo(() => {
    if (category === 'cpu') return allocatable;
    if (category === 'memory' && allocatable !== undefined) {
      return allocatable * 1024 * 1024;
    }
    return undefined;
  }, [category, allocatable]);

  const nodeGaugeData = useMemo(() => {
    if (!isNode || (category !== 'cpu' && category !== 'memory')) {
      return null;
    }

    let latestVal = 0;
    if (category === 'cpu') {
      const raw = latestOf(result, 'cpu.usage');
      latestVal = raw !== null ? Math.round(raw * 1000) / 1000 : 0;
    } else {
      const raw = latestOf(result, 'memory.usage');
      latestVal = raw !== null ? Math.round((raw / (1024 * 1024)) * 100) / 100 : 0;
    }

    const gaugeRings: GaugeRing[] =
      dataAvailable && allocatable && allocatable > 0 && latestVal > 0
        ? [{ name: 'Usage', value: latestVal, color: '--color-accent' }]
        : [];

    const gaugeCentre: string | undefined =
      dataAvailable && allocatable && allocatable > 0 && latestVal > 0
        ? `${Math.round((latestVal / allocatable) * 100)}%`
        : undefined;

    return { latestVal, gaugeRings, gaugeCentre };
  }, [isNode, category, result, allocatable, dataAvailable]);

  // Check if stacked per-pod chart applies
  const hasPerPod = Boolean(
    isMultiPodOrNamespace &&
    (category === 'cpu' || category === 'memory') &&
    result?.perPod?.[category] &&
    Object.keys(result.perPod[category] ?? {}).length > 0
  );

  const stackedData = useMemo(() => {
    if (!hasPerPod) return null;
    return promStacked(result, category as 'cpu' | 'memory');
  }, [hasPerPod, result, category]);

  const lineChartData = useMemo(() => {
    return promChart(result, category, { allocatable: chartAlloc });
  }, [result, category, chartAlloc]);

  // Compute Value Line text
  const valueLine = useMemo<string | null>(() => {
    if (!dataAvailable) return null;

    if (hasPerPod && stackedData) {
      const rawUsage = latestOf(result, `${category}.usage` as KubePromSeriesKey);
      let nowVal: number | null = null;
      if (rawUsage !== null) {
        nowVal =
          category === 'cpu'
            ? rawUsage * (stackedData.unit === 'm' ? 1000 : 1)
            : rawUsage / (stackedData.unit === 'GiB' ? 1024 * 1024 * 1024 : 1024 * 1024);
      } else {
        let sum = 0;
        let count = 0;
        for (const s of stackedData.series) {
          const vals = s.values.filter((v): v is number => v !== null && Number.isFinite(v));
          if (vals.length > 0) {
            sum += vals[vals.length - 1];
            count++;
          }
        }
        if (count > 0) nowVal = sum;
      }

      const parts: string[] = [];
      if (nowVal !== null) {
        parts.push(`Now ${formatNumber(nowVal, stackedData.precision)} ${stackedData.unit}`);
      }
      const reqVal = latestOf(result, `${category}.requests` as KubePromSeriesKey);
      if (reqVal !== null) {
        const factor =
          category === 'cpu'
            ? stackedData.unit === 'm'
              ? 1000
              : 1
            : 1 / (stackedData.unit === 'GiB' ? 1024 * 1024 * 1024 : 1024 * 1024);
        parts.push(`Requests ${formatNumber(reqVal * factor, stackedData.precision)}`);
      }
      const limVal = latestOf(result, `${category}.limits` as KubePromSeriesKey);
      if (limVal !== null) {
        const factor =
          category === 'cpu'
            ? stackedData.unit === 'm'
              ? 1000
              : 1
            : 1 / (stackedData.unit === 'GiB' ? 1024 * 1024 * 1024 : 1024 * 1024);
        parts.push(`Limits ${formatNumber(limVal * factor, stackedData.precision)}`);
      }
      return parts.length > 0 ? parts.join(' · ') : null;
    }

    if (category === 'network') {
      const divisor = lineChartData.unit === 'MiB/s' ? 1024 * 1024 : 1024;
      const rx = latestOf(result, 'network.rx');
      const tx = latestOf(result, 'network.tx');
      const parts: string[] = [];
      if (rx !== null) {
        parts.push(
          `Receive ${formatNumber(rx / divisor, lineChartData.precision)} ${lineChartData.unit}`
        );
      }
      if (tx !== null) {
        parts.push(
          `Transmit ${formatNumber(tx / divisor, lineChartData.precision)} ${lineChartData.unit}`
        );
      }
      return parts.length > 0 ? parts.join(' · ') : null;
    }

    // Default line chart (cpu, memory, filesystem)
    const rawUsage = latestOf(result, `${category}.usage` as KubePromSeriesKey);
    const parts: string[] = [];
    if (rawUsage !== null) {
      let factor = 1;
      if (category === 'cpu') {
        factor = lineChartData.unit === 'm' ? 1000 : 1;
      } else {
        factor = 1 / (lineChartData.unit === 'GiB' ? 1024 * 1024 * 1024 : 1024 * 1024);
      }
      // A Node page: say whether this is the host's own figure or only what its containers add up to.
      const basis = (category === 'cpu' || category === 'memory') && result?.usageBasis?.[category];
      const basisText =
        basis === 'node' ? ' (whole node)' : basis === 'containers' ? ' (containers only)' : '';
      parts.push(
        `Now ${formatNumber(rawUsage * factor, lineChartData.precision)} ${lineChartData.unit}${basisText}`
      );
    }
    for (const ml of lineChartData.markLines) {
      parts.push(`${ml.name} ${formatNumber(ml.value, lineChartData.precision)}`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }, [dataAvailable, hasPerPod, stackedData, category, result, lineChartData]);

  // 1. Node with Gauge beside LineChart
  if (isNode && nodeGaugeData) {
    return (
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="w-full shrink-0 sm:w-44">
          <ConcentricGauge
            title={category === 'cpu' ? 'CPU' : 'Memory'}
            unit={category === 'cpu' ? 'cores' : 'MiB'}
            total={allocatable ?? 0}
            rings={nodeGaugeData.gaugeRings}
            centre={nodeGaugeData.gaugeCentre}
            height={160}
            emptyText={emptyText}
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {valueLine && <div className="text-text-muted font-mono text-xs">{valueLine}</div>}
          <LineChart
            times={lineChartData.times}
            series={lineChartData.series}
            markLines={lineChartData.markLines}
            unit={lineChartData.unit}
            precision={lineChartData.precision}
            height={160}
            emptyText={emptyText}
          />
        </div>
      </div>
    );
  }

  // 2. StackedAreaChart for multi-pod / namespace with perPod data
  if (hasPerPod && stackedData) {
    return (
      <div className="flex flex-col gap-1">
        {valueLine && <div className="text-text-muted font-mono text-xs">{valueLine}</div>}
        <StackedAreaChart
          times={stackedData.times}
          series={stackedData.series}
          unit={stackedData.unit}
          precision={stackedData.precision}
          height={180}
          emptyText={emptyText}
        />
      </div>
    );
  }

  // 3. Default LineChart
  return (
    <div className="flex flex-col gap-1">
      {valueLine && <div className="text-text-muted font-mono text-xs">{valueLine}</div>}
      <LineChart
        times={lineChartData.times}
        series={lineChartData.series}
        markLines={lineChartData.markLines}
        unit={lineChartData.unit}
        precision={lineChartData.precision}
        height={180}
        emptyText={emptyText}
      />
    </div>
  );
}
