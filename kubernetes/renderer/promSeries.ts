import type { ChartMarkLine, ChartSeries } from './components/charts';
import type {
  KubeMetricCategory,
  KubeMetricsConfig,
  KubePromRangeResult,
  KubePromSeriesKey
} from '@ext/kubernetes/shared/types';

export interface PromChartOptions {
  /** Allocatable resource (cores or bytes) for a node if not present in Prometheus series. */
  allocatable?: number;
}

export interface PromChartResult {
  times: number[];
  series: ChartSeries[];
  markLines: ChartMarkLine[];
  unit: string;
  precision: number;
}

export interface PromStackedResult {
  times: number[];
  series: ChartSeries[];
  unit: string;
  precision: number;
}

const CATEGORY_SERIES_KEYS: Record<KubeMetricCategory, KubePromSeriesKey[]> = {
  cpu: ['cpu.usage', 'cpu.requests', 'cpu.limits', 'cpu.allocatable'],
  memory: ['memory.usage', 'memory.requests', 'memory.limits', 'memory.allocatable'],
  network: ['network.rx', 'network.tx'],
  filesystem: ['filesystem.usage', 'filesystem.limit']
};

/**
 * Return the last non-null finite value of a series, or null if absent or all null.
 */
export function latestOf(
  result: KubePromRangeResult | null | undefined,
  key: KubePromSeriesKey
): number | null {
  const vals = result?.series?.[key];
  if (!vals || !Array.isArray(vals)) return null;
  for (let i = vals.length - 1; i >= 0; i--) {
    const v = vals[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      return v;
    }
  }
  return null;
}

/**
 * True when the result has at least one non-null finite reading for the category.
 */
export function hasData(
  result: KubePromRangeResult | null | undefined,
  category: KubeMetricCategory
): boolean {
  if (!result) return false;
  const keys = CATEGORY_SERIES_KEYS[category];
  if (keys) {
    for (const key of keys) {
      const vals = result.series?.[key];
      if (vals && vals.some(v => v !== null && v !== undefined && Number.isFinite(v))) {
        return true;
      }
    }
  }
  if (category === 'cpu' || category === 'memory') {
    const perPod = result.perPod?.[category];
    if (perPod) {
      for (const vals of Object.values(perPod)) {
        if (vals && vals.some(v => v !== null && v !== undefined && Number.isFinite(v))) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Categories visible for the given source and settings.
 * Network and filesystem exist only for Prometheus.
 * config.hiddenCategories removes categories; CPU is always visible.
 */
export function visibleCategories(
  config: Pick<KubeMetricsConfig, 'hiddenCategories'> | null | undefined,
  using: 'prometheus' | 'metrics-server' | 'none'
): KubeMetricCategory[] {
  if (using === 'none') return [];
  const base: KubeMetricCategory[] =
    using === 'prometheus' ? ['cpu', 'memory', 'network', 'filesystem'] : ['cpu', 'memory'];

  const hidden = new Set(config?.hiddenCategories ?? []);
  return base.filter(c => c === 'cpu' || !hidden.has(c));
}

/**
 * Clamp a category to one that is visible (e.g. switching to metrics-server while on Network gives cpu).
 */
export function clampCategory(
  category: KubeMetricCategory,
  config: Pick<KubeMetricsConfig, 'hiddenCategories'> | null | undefined,
  using: 'prometheus' | 'metrics-server' | 'none'
): KubeMetricCategory {
  const visible = visibleCategories(config, using);
  if (visible.includes(category)) return category;
  return visible[0] ?? 'cpu';
}

/**
 * Transform a raw KubePromRangeResult into chart series and mark lines for cpu, memory, network, or filesystem.
 */
export function promChart(
  result: KubePromRangeResult | null | undefined,
  category: KubeMetricCategory,
  options?: PromChartOptions
): PromChartResult {
  const times = result?.times ?? [];

  if (category === 'cpu') {
    const usageRaw = result?.series?.['cpu.usage'] ?? [];
    const reqVal = latestOf(result, 'cpu.requests');
    const limVal = latestOf(result, 'cpu.limits');
    const allocVal = latestOf(result, 'cpu.allocatable') ?? options?.allocatable ?? null;

    const markLinesRaw: Array<{ name: string; value: number }> = [];
    if (reqVal !== null) markLinesRaw.push({ name: 'Requests', value: reqVal });
    if (limVal !== null) markLinesRaw.push({ name: 'Limits', value: limVal });
    if (allocVal !== null) markLinesRaw.push({ name: 'Allocatable', value: allocVal });

    const nonNullUsage = usageRaw.filter((v): v is number => v !== null && Number.isFinite(v));
    const allValues = [...nonNullUsage, ...markLinesRaw.map(m => m.value)];
    const isMilli = allValues.length > 0 && allValues.every(v => v < 1);

    const factor = isMilli ? 1000 : 1;
    const unit = isMilli ? 'm' : 'cores';
    const precision = isMilli ? 0 : 2;

    const series: ChartSeries[] = [];
    if (result?.series?.['cpu.usage']) {
      series.push({
        name: 'Usage',
        color: '--color-accent',
        values: usageRaw.map(v => (v === null ? null : v * factor))
      });
    }

    const markLines: ChartMarkLine[] = markLinesRaw.map(m => ({
      name: m.name,
      value: m.value * factor
    }));

    return {
      times,
      series,
      markLines,
      unit,
      precision
    };
  }

  if (category === 'memory') {
    const usageRaw = result?.series?.['memory.usage'] ?? [];
    const reqVal = latestOf(result, 'memory.requests');
    const limVal = latestOf(result, 'memory.limits');
    const allocVal = latestOf(result, 'memory.allocatable') ?? options?.allocatable ?? null;

    const markLinesRaw: Array<{ name: string; value: number }> = [];
    if (reqVal !== null) markLinesRaw.push({ name: 'Requests', value: reqVal });
    if (limVal !== null) markLinesRaw.push({ name: 'Limits', value: limVal });
    if (allocVal !== null) markLinesRaw.push({ name: 'Allocatable', value: allocVal });

    const GIB_BYTES = 1024 * 1024 * 1024;
    const MIB_BYTES = 1024 * 1024;

    const nonNullUsage = usageRaw.filter((v): v is number => v !== null && Number.isFinite(v));
    const allValues = [...nonNullUsage, ...markLinesRaw.map(m => m.value)];
    const peak = allValues.length > 0 ? Math.max(...allValues) : 0;

    const isGiB = peak >= GIB_BYTES;
    const divisor = isGiB ? GIB_BYTES : MIB_BYTES;
    const unit = isGiB ? 'GiB' : 'MiB';
    const precision = 2;

    const series: ChartSeries[] = [];
    if (result?.series?.['memory.usage']) {
      series.push({
        name: 'Usage',
        color: '--color-accent',
        values: usageRaw.map(v => (v === null ? null : v / divisor))
      });
    }

    const markLines: ChartMarkLine[] = markLinesRaw.map(m => ({
      name: m.name,
      value: m.value / divisor
    }));

    return {
      times,
      series,
      markLines,
      unit,
      precision
    };
  }

  if (category === 'network') {
    const rxRaw = result?.series?.['network.rx'];
    const txRaw = result?.series?.['network.tx'];

    const nonNullRx = (rxRaw ?? []).filter((v): v is number => v !== null && Number.isFinite(v));
    const nonNullTx = (txRaw ?? []).filter((v): v is number => v !== null && Number.isFinite(v));
    const allValues = [...nonNullRx, ...nonNullTx];
    const peak = allValues.length > 0 ? Math.max(...allValues) : 0;

    const MIB_S = 1024 * 1024;
    const KIB_S = 1024;

    const isMiB = peak >= MIB_S;
    const divisor = isMiB ? MIB_S : KIB_S;
    const unit = isMiB ? 'MiB/s' : 'KiB/s';
    const precision = 2;

    const series: ChartSeries[] = [];
    if (rxRaw) {
      series.push({
        name: 'Receive',
        color: '--color-accent',
        values: rxRaw.map(v => (v === null ? null : v / divisor))
      });
    }
    if (txRaw) {
      series.push({
        name: 'Transmit',
        color: '--color-success',
        values: txRaw.map(v => (v === null ? null : v / divisor))
      });
    }

    return {
      times,
      series,
      markLines: [],
      unit,
      precision
    };
  }

  // category === 'filesystem'
  const usageRaw = result?.series?.['filesystem.usage'] ?? [];
  const limVal = latestOf(result, 'filesystem.limit');

  const markLinesRaw: Array<{ name: string; value: number }> = [];
  if (limVal !== null) markLinesRaw.push({ name: 'Limit', value: limVal });

  const GIB_BYTES = 1024 * 1024 * 1024;
  const MIB_BYTES = 1024 * 1024;

  const nonNullUsage = usageRaw.filter((v): v is number => v !== null && Number.isFinite(v));
  const allValues = [...nonNullUsage, ...markLinesRaw.map(m => m.value)];
  const peak = allValues.length > 0 ? Math.max(...allValues) : 0;

  const isGiB = peak >= GIB_BYTES;
  const divisor = isGiB ? GIB_BYTES : MIB_BYTES;
  const unit = isGiB ? 'GiB' : 'MiB';
  const precision = 2;

  const series: ChartSeries[] = [];
  if (result?.series?.['filesystem.usage']) {
    series.push({
      name: 'Usage',
      color: '--color-accent',
      values: usageRaw.map(v => (v === null ? null : v / divisor))
    });
  }

  const markLines: ChartMarkLine[] = markLinesRaw.map(m => ({
    name: m.name,
    value: m.value / divisor
  }));

  return {
    times,
    series,
    markLines,
    unit,
    precision
  };
}

/**
 * Per-pod stacked series from result.perPod?.[category] (cpu or memory only).
 * Backend sends top 12 pods plus an others entry.
 * Empty when perPod is absent.
 */
export function promStacked(
  result: KubePromRangeResult | null | undefined,
  category: 'cpu' | 'memory'
): PromStackedResult {
  const times = result?.times ?? [];
  const perPodCategory = result?.perPod?.[category];

  if (!perPodCategory || typeof perPodCategory !== 'object') {
    return {
      times,
      series: [],
      unit: category === 'cpu' ? 'cores' : 'MiB',
      precision: 2
    };
  }

  const podEntries = Object.entries(perPodCategory);
  if (podEntries.length === 0) {
    return {
      times,
      series: [],
      unit: category === 'cpu' ? 'cores' : 'MiB',
      precision: 2
    };
  }

  if (category === 'cpu') {
    const allNumbers: number[] = [];
    for (const [, vals] of podEntries) {
      if (Array.isArray(vals)) {
        for (const v of vals) {
          if (v !== null && v !== undefined && Number.isFinite(v)) {
            allNumbers.push(v);
          }
        }
      }
    }

    const isMilli = allNumbers.length > 0 && allNumbers.every(v => v < 1);
    const factor = isMilli ? 1000 : 1;
    const unit = isMilli ? 'm' : 'cores';
    const precision = isMilli ? 0 : 2;

    const series: ChartSeries[] = podEntries.map(([podName, vals]) => ({
      name: podName,
      values: (vals ?? []).map(v => (v === null ? null : v * factor))
    }));

    return {
      times,
      series,
      unit,
      precision
    };
  }

  // category === 'memory'
  const GIB_BYTES = 1024 * 1024 * 1024;
  const MIB_BYTES = 1024 * 1024;

  const allNumbers: number[] = [];
  for (const [, vals] of podEntries) {
    if (Array.isArray(vals)) {
      for (const v of vals) {
        if (v !== null && v !== undefined && Number.isFinite(v)) {
          allNumbers.push(v);
        }
      }
    }
  }

  const peak = allNumbers.length > 0 ? Math.max(...allNumbers) : 0;
  const isGiB = peak >= GIB_BYTES;
  const divisor = isGiB ? GIB_BYTES : MIB_BYTES;
  const unit = isGiB ? 'GiB' : 'MiB';
  const precision = 2;

  const series: ChartSeries[] = podEntries.map(([podName, vals]) => ({
    name: podName,
    values: (vals ?? []).map(v => (v === null ? null : v / divisor))
  }));

  return {
    times,
    series,
    unit,
    precision
  };
}
