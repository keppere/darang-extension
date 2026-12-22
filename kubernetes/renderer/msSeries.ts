import type { KubePromRangeResult, KubePromSeriesKey } from '@ext/kubernetes/shared/types';
import { MAX_STACKED_SERIES } from '@ext/kubernetes/shared/kubePromql';
import { rangeOf, sumSeries, type Sample } from './metrics';

/**
 * metrics-server readings as the result a chart draws, so the panel has ONE body whichever source the numbers come from
 * (`MetricsBody`): the same value line, requests and limits, units, node gauge and per-pod stack. CPU is in cores and memory in bytes, as
 * a Prometheus result is. `null` when fewer than two readings are in range: a line needs two, and the panel says "Collecting data...".
 */

export const MS_SOURCE = 'metrics-server';

interface Reading {
  at: number;
  cpuMilli: number;
  memoryBytes: number;
}

const cores = (milli: number) => milli / 1000;

function shaped(
  samples: readonly Sample[],
  extra?: Partial<KubePromRangeResult>
): KubePromRangeResult | null {
  if (samples.length < 2) return null;
  const last = samples[samples.length - 1].at;
  return {
    available: true,
    source: MS_SOURCE,
    times: samples.map(s => s.at),
    series: {
      'cpu.usage': samples.map(s => cores(s.cpuMilli)),
      'memory.usage': samples.map(s => s.memoryBytes)
    },
    readAt: last,
    ...extra
  };
}

const toSamples = (readings: readonly Reading[]): Sample[] =>
  readings.map(r => ({ at: r.at, cpuMilli: r.cpuMilli, memoryBytes: r.memoryBytes }));

/** One pod or one node. */
export function singleMsResult(
  readings: readonly Reading[],
  rangeMs: number
): KubePromRangeResult | null {
  return shaped(rangeOf(toSamples(readings), rangeMs));
}

/** Several pods (a workload's, a namespace's, an application's): their sum, and each pod's own series for the stack. */
export function podsMsResult(
  pods: ReadonlyArray<{ name: string; readings: readonly Reading[] }>,
  rangeMs: number
): KubePromRangeResult | null {
  const inRange = pods
    .map(p => ({ name: p.name, samples: rangeOf(toSamples(p.readings), rangeMs) }))
    .filter(p => p.samples.length > 0);
  if (inRange.length === 0) return null;

  const total = shaped(sumSeries(inRange.map(p => p.samples)));
  if (!total) return null;
  // A single pod has nothing to stack.
  if (inRange.length < 2) return total;

  const valueAt = (samples: readonly Sample[], key: 'cpu' | 'memory') => {
    const byTime = new Map(samples.map(s => [s.at, s] as const));
    return total.times.map(t => {
      const s = byTime.get(t);
      return s ? (key === 'cpu' ? cores(s.cpuMilli) : s.memoryBytes) : null;
    });
  };

  const perPod: NonNullable<KubePromRangeResult['perPod']> = {};
  for (const key of ['cpu', 'memory'] as const) {
    const ranked = inRange
      .map(p => ({ ...p, values: valueAt(p.samples, key) }))
      .sort((a, b) => {
        const latest = (v: Array<number | null>) => [...v].reverse().find(x => x !== null) ?? 0;
        return latest(b.values) - latest(a.values) || a.name.localeCompare(b.name);
      });
    // At most MAX_STACKED_SERIES in all, as the Prometheus side does: the busiest pods, then everything else as `others`.
    const keep = ranked.length <= MAX_STACKED_SERIES ? ranked.length : MAX_STACKED_SERIES - 1;
    const top = ranked.slice(0, keep);
    const rest = ranked.slice(keep);
    const entries: Record<string, Array<number | null>> = {};
    for (const p of top) entries[p.name] = p.values;
    if (rest.length > 0) {
      entries.others = total.times.map((_, i) => {
        let sum = 0;
        let any = false;
        for (const p of rest) {
          const v = p.values[i];
          if (v !== null) {
            sum += v;
            any = true;
          }
        }
        return any ? sum : null;
      });
    }
    perPod[key] = entries;
  }
  return { ...total, perPod };
}

/**
 * A pod's requests and limits come from its own spec, whatever the source (metrics-server has none, and a Prometheus without
 * kube-state-metrics has none): lines where the source gave none. CPU in cores, memory in MiB, as `podResourceTotals` returns them.
 */
export function withSpecLimits(
  result: KubePromRangeResult | null,
  totals: { cpuRequest?: number; cpuLimit?: number; memoryRequest?: number; memoryLimit?: number }
): KubePromRangeResult | null {
  if (!result || result.times.length === 0) return result;
  const MIB = 1024 * 1024;
  const wanted: Array<[KubePromSeriesKey, number | undefined]> = [
    ['cpu.requests', totals.cpuRequest],
    ['cpu.limits', totals.cpuLimit],
    [
      'memory.requests',
      totals.memoryRequest === undefined ? undefined : totals.memoryRequest * MIB
    ],
    ['memory.limits', totals.memoryLimit === undefined ? undefined : totals.memoryLimit * MIB]
  ];
  const series = { ...result.series };
  let changed = false;
  for (const [key, value] of wanted) {
    const have = series[key]?.some(v => v !== null && Number.isFinite(v));
    if (value !== undefined && !have) {
      series[key] = result.times.map(() => value);
      changed = true;
    }
  }
  return changed ? { ...result, series } : result;
}
