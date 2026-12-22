import type { KubeMetricsRow, KubeObjectRef, KubeTableColumn } from '@ext/kubernetes/shared/types';
import { formatCpu, formatMemory } from '@ext/kubernetes/shared/kubeQuantity';
import type { ListData } from './listRows';

/** What names a pod or a node in a metrics answer and in a list. */
export const metricKey = (item: { namespace?: string; name: string }): string =>
  item.namespace ? `${item.namespace}/${item.name}` : item.name;

const percent = (used: number, of?: number): string =>
  of && of > 0 ? `${Math.round((used / of) * 100)}%` : '';

/** The list with CPU and memory columns appended (a share of what a node can give, for nodes). */
export function withMetrics(
  list: ListData,
  kind: 'pods' | 'nodes',
  rows: ReadonlyMap<string, KubeMetricsRow>
): ListData {
  const extra: KubeTableColumn[] =
    kind === 'nodes'
      ? [
          { name: 'CPU use', type: 'string', priority: 0 },
          { name: 'CPU %', type: 'string', priority: 0 },
          { name: 'Memory use', type: 'string', priority: 0 },
          { name: 'Memory %', type: 'string', priority: 0 }
        ]
      : [
          { name: 'CPU use', type: 'string', priority: 0 },
          { name: 'Memory use', type: 'string', priority: 0 }
        ];
  const cells = (ref: KubeObjectRef): Array<string | null> => {
    const m = rows.get(metricKey(ref));
    if (!m) return extra.map(() => null);
    return kind === 'nodes'
      ? [
          formatCpu(m.cpuMilli),
          percent(m.cpuMilli, m.allocatable?.cpuMilli),
          formatMemory(m.memoryBytes),
          percent(m.memoryBytes, m.allocatable?.memoryBytes)
        ]
      : [formatCpu(m.cpuMilli), formatMemory(m.memoryBytes)];
  };
  return {
    ...list,
    columns: [...list.columns, ...extra],
    rows: list.rows.map((row, i) => [...row, ...cells(list.refs[i])])
  };
}

export interface Sample {
  at: number;
  cpuMilli: number;
  memoryBytes: number;
  containers?: Array<{ name: string; cpuMilli: number; memoryBytes: number }>;
}

const MAX_SAMPLES = 40;
/** An object missing from this many polls in a row is forgotten. */
const FORGET_AFTER_POLLS = 2;

/**
 * The last readings of each pod or node, for the sparklines (metrics-server only knows the present). Bounded: 40
 * readings each, and an object gone from the answer for two polls is dropped, so a cluster whose pods come and go
 * cannot make it grow.
 */
export class MetricsHistory {
  private readonly series = new Map<string, { samples: Sample[]; missed: number }>();

  record(rows: readonly KubeMetricsRow[], at: number): void {
    const seen = new Set<string>();
    for (const row of rows) {
      const key = metricKey(row);
      seen.add(key);
      const entry = this.series.get(key) ?? { samples: [], missed: 0 };
      entry.missed = 0;
      entry.samples.push({
        at,
        cpuMilli: row.cpuMilli,
        memoryBytes: row.memoryBytes,
        ...(row.containers ? { containers: row.containers } : {})
      });
      if (entry.samples.length > MAX_SAMPLES)
        entry.samples.splice(0, entry.samples.length - MAX_SAMPLES);
      this.series.set(key, entry);
    }
    for (const [key, entry] of this.series) {
      if (seen.has(key)) continue;
      if (++entry.missed >= FORGET_AFTER_POLLS) this.series.delete(key);
    }
  }

  loadFromSeries(entries: Iterable<[string, readonly Sample[]]>): void {
    this.series.clear();
    for (const [key, samples] of entries) {
      this.series.set(key, { samples: samples.slice(-MAX_SAMPLES), missed: 0 });
    }
  }

  samples(key: string): readonly Sample[] {
    const direct = this.series.get(key)?.samples;
    if (direct) return direct;
    if (key.startsWith('pods:') || key.startsWith('nodes:')) {
      return this.series.get(key.replace(/^(pods|nodes):/, ''))?.samples ?? [];
    }
    return [];
  }

  get size(): number {
    return this.series.size;
  }

  clear(): void {
    this.series.clear();
  }
}

/**
 * Sum a list of series aligned by reading time (`at`).
 * A missing point in a series at timestamp `t` is skipped, not zeroed.
 */
export function sumSeries(seriesList: readonly (readonly Sample[])[]): Sample[] {
  if (seriesList.length === 0) return [];

  const timeSet = new Set<number>();
  for (const s of seriesList) {
    for (const pt of s) {
      timeSet.add(pt.at);
    }
  }
  const times = Array.from(timeSet).sort((a, b) => a - b);

  const seriesMaps = seriesList.map(s => {
    const map = new Map<number, Sample>();
    for (const pt of s) map.set(pt.at, pt);
    return map;
  });

  const out: Sample[] = [];
  for (const t of times) {
    let cpuMilli = 0;
    let memoryBytes = 0;
    let count = 0;
    const containerMap = new Map<string, { cpuMilli: number; memoryBytes: number }>();
    let hasContainers = false;

    for (const map of seriesMaps) {
      const pt = map.get(t);
      if (!pt) continue; // missing point is skipped, not zero
      cpuMilli += pt.cpuMilli;
      memoryBytes += pt.memoryBytes;
      count++;
      if (pt.containers) {
        hasContainers = true;
        for (const c of pt.containers) {
          const prev = containerMap.get(c.name);
          if (prev) {
            prev.cpuMilli += c.cpuMilli;
            prev.memoryBytes += c.memoryBytes;
          } else {
            containerMap.set(c.name, { cpuMilli: c.cpuMilli, memoryBytes: c.memoryBytes });
          }
        }
      }
    }

    if (count > 0) {
      const sample: Sample = { at: t, cpuMilli, memoryBytes };
      if (hasContainers) {
        sample.containers = Array.from(containerMap.entries()).map(([name, c]) => ({
          name,
          cpuMilli: c.cpuMilli,
          memoryBytes: c.memoryBytes
        }));
      }
      out.push(sample);
    }
  }

  return out;
}

type TopNTarget =
  | readonly Sample[]
  | { series: readonly Sample[]; [key: string]: unknown }
  | { samples: readonly Sample[]; [key: string]: unknown };

function getSamples(item: TopNTarget): readonly Sample[] {
  if (Array.isArray(item)) return item;
  if ('series' in item && Array.isArray(item.series)) return item.series;
  if ('samples' in item && Array.isArray(item.samples)) return item.samples;
  return [];
}

/**
 * Top N items from a series list, ranked by their latest reading (CPU or memory).
 */
export function topN<T extends TopNTarget>(
  seriesList: readonly T[],
  n: number,
  by: 'cpu' | 'memory'
): T[] {
  if (n <= 0 || seriesList.length === 0) return [];

  const scored = seriesList.map(item => {
    const samples = getSamples(item);
    const latest = samples.length > 0 ? samples[samples.length - 1] : null;
    const value = latest ? (by === 'cpu' ? latest.cpuMilli : latest.memoryBytes) : 0;
    return { item, value };
  });

  scored.sort((a, b) => b.value - a.value);
  return scored.slice(0, n).map(s => s.item);
}

/**
 * Filter a series to samples within the given time window `ms` ending at `now`
 * (or ending at the latest sample if `now` is omitted).
 */
export function rangeOf(series: readonly Sample[], ms: number, now?: number): Sample[] {
  if (series.length === 0 || ms <= 0) return [];
  const end = now ?? series[series.length - 1]?.at ?? 0;
  const start = end - ms;
  return series.filter(s => s.at >= start && s.at <= end);
}

/** The points of a sparkline in a box, as an SVG path; empty for fewer than two values. */
export function sparklinePath(values: readonly number[], width: number, height: number): string {
  if (values.length < 2) return '';
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const step = width / (values.length - 1);
  return values
    .map((v, i) => {
      const x = (i * step).toFixed(1);
      // A flat line sits in the middle.
      const y = (max === min ? height / 2 : height - ((v - min) / span) * height).toFixed(1);
      return `${i === 0 ? 'M' : 'L'}${x} ${y}`;
    })
    .join(' ');
}
