import { describe, it, expect } from 'vitest';
import type { KubeMetricsRow, KubeObjectRef, KubeTableResult } from '@ext/kubernetes/shared/types';
import { fromTable } from './listRows';
import {
  MetricsHistory,
  metricKey,
  rangeOf,
  sparklinePath,
  sumSeries,
  topN,
  withMetrics
} from './metrics';

const info = {
  group: '',
  version: 'v1',
  resource: 'pods',
  kind: 'Pod',
  singular: 'pod',
  namespaced: true,
  verbs: [],
  shortNames: []
};
const ref = (name: string, namespace?: string): KubeObjectRef => ({
  group: '',
  version: 'v1',
  resource: 'pods',
  name,
  namespace
});
const table = (names: Array<[string, string?]>): KubeTableResult => ({
  resource: info,
  columns: [{ name: 'Name', type: 'string', priority: 0 }],
  rows: names.map(([n]) => [n]),
  refs: names.map(([n, ns]) => ref(n, ns))
});
const row = (
  name: string,
  cpuMilli: number,
  memoryBytes: number,
  namespace?: string,
  allocatable?: KubeMetricsRow['allocatable']
): KubeMetricsRow => ({
  name,
  namespace,
  cpuMilli,
  memoryBytes,
  allocatable
});

describe('withMetrics', () => {
  it('adds CPU and memory to pods by namespace and name, leaving unknown pods empty', () => {
    const list = fromTable(
      table([
        ['a', 'shop'],
        ['b', 'shop'],
        ['c', 'other']
      ])
    );
    const out = withMetrics(
      list,
      'pods',
      new Map([[metricKey({ namespace: 'shop', name: 'a' }), row('a', 250, 128 * 2 ** 20, 'shop')]])
    );
    expect(out.columns.map(c => c.name)).toEqual(['Name', 'CPU use', 'Memory use']);
    expect(out.rows).toEqual([
      ['a', '250m', '128Mi'],
      ['b', null, null],
      ['c', null, null]
    ]);
    // The refs still line up with the rows.
    expect(out.refs).toBe(list.refs);
  });

  it('gives a node’s use as a share of what it can allocate', () => {
    const list = fromTable({ ...table([['n1']]), refs: [{ ...ref('n1'), resource: 'nodes' }] });
    const out = withMetrics(
      list,
      'nodes',
      new Map([
        [
          'n1',
          row('n1', 1000, 2 * 2 ** 30, undefined, { cpuMilli: 4000, memoryBytes: 8 * 2 ** 30 })
        ]
      ])
    );
    expect(out.columns.map(c => c.name)).toEqual([
      'Name',
      'CPU use',
      'CPU %',
      'Memory use',
      'Memory %'
    ]);
    expect(out.rows[0]).toEqual(['n1', '1', '25%', '2Gi', '25%']);
  });

  it('leaves the share empty when the node’s capacity is unknown', () => {
    const list = fromTable({ ...table([['n1']]), refs: [{ ...ref('n1'), resource: 'nodes' }] });
    const out = withMetrics(list, 'nodes', new Map([['n1', row('n1', 500, 2 ** 20)]]));
    expect(out.rows[0]).toEqual(['n1', '500m', '', '1Mi', '']);
  });
});

describe('MetricsHistory', () => {
  it('keeps the last 40 readings of each object', () => {
    const history = new MetricsHistory();
    for (let i = 0; i < 60; i++) history.record([row('a', i, i, 'shop')], i);
    const samples = history.samples('shop/a');
    expect(samples).toHaveLength(40);
    expect(samples[0].cpuMilli).toBe(20);
    expect(samples.at(-1)?.cpuMilli).toBe(59);
  });

  it('forgets an object that has been gone for two polls, and not one that missed a single poll', () => {
    const history = new MetricsHistory();
    history.record([row('a', 1, 1, 'shop'), row('b', 1, 1, 'shop')], 1);
    history.record([row('a', 2, 2, 'shop')], 2);
    expect(history.size).toBe(2);
    history.record([row('a', 3, 3, 'shop'), row('b', 3, 3, 'shop')], 3);
    expect(history.samples('shop/b')).toHaveLength(2);
    history.record([row('a', 4, 4, 'shop')], 4);
    history.record([row('a', 5, 5, 'shop')], 5);
    expect(history.size).toBe(1);
    expect(history.samples('shop/b')).toEqual([]);
  });

  it('does not grow with a cluster whose pods come and go', () => {
    const history = new MetricsHistory();
    for (let i = 0; i < 200; i++) history.record([row(`job-${i}`, 1, 1, 'ci')], i);
    expect(history.size).toBeLessThanOrEqual(2);
  });
});

describe('sparklinePath', () => {
  it('draws nothing for fewer than two readings', () => {
    expect(sparklinePath([], 60, 16)).toBe('');
    expect(sparklinePath([3], 60, 16)).toBe('');
  });

  it('puts the high on top, the low at the bottom, and a flat line in the middle', () => {
    expect(sparklinePath([0, 10], 60, 16)).toBe('M0.0 16.0 L60.0 0.0');
    expect(sparklinePath([5, 5, 5], 60, 16)).toBe('M0.0 8.0 L30.0 8.0 L60.0 8.0');
  });
});

describe('sumSeries', () => {
  it('returns empty array for empty input', () => {
    expect(sumSeries([])).toEqual([]);
    expect(sumSeries([[]])).toEqual([]);
  });

  it('sums series aligned by time, skipping missing points without zeroing or dropping timestamps', () => {
    const s1 = [
      { at: 1000, cpuMilli: 100, memoryBytes: 1024 },
      { at: 2000, cpuMilli: 150, memoryBytes: 2048 },
      { at: 3000, cpuMilli: 200, memoryBytes: 4096 }
    ];
    // s2 is missing a point at t = 2000
    const s2 = [
      { at: 1000, cpuMilli: 50, memoryBytes: 512 },
      { at: 3000, cpuMilli: 75, memoryBytes: 1024 }
    ];

    const summed = sumSeries([s1, s2]);
    expect(summed).toHaveLength(3);
    // At 1000: both s1 and s2 present
    expect(summed[0]).toEqual({ at: 1000, cpuMilli: 150, memoryBytes: 1536 });
    // At 2000: s2 missing point is skipped, not zero
    expect(summed[1]).toEqual({ at: 2000, cpuMilli: 150, memoryBytes: 2048 });
    // At 3000: both s1 and s2 present
    expect(summed[2]).toEqual({ at: 3000, cpuMilli: 275, memoryBytes: 5120 });
  });

  it('aggregates containers by name when present', () => {
    const s1 = [
      {
        at: 1000,
        cpuMilli: 100,
        memoryBytes: 1000,
        containers: [{ name: 'main', cpuMilli: 100, memoryBytes: 1000 }]
      }
    ];
    const s2 = [
      {
        at: 1000,
        cpuMilli: 200,
        memoryBytes: 2000,
        containers: [
          { name: 'main', cpuMilli: 150, memoryBytes: 1500 },
          { name: 'sidecar', cpuMilli: 50, memoryBytes: 500 }
        ]
      }
    ];

    const summed = sumSeries([s1, s2]);
    expect(summed).toHaveLength(1);
    expect(summed[0].cpuMilli).toBe(300);
    expect(summed[0].memoryBytes).toBe(3000);
    expect(summed[0].containers).toEqual([
      { name: 'main', cpuMilli: 250, memoryBytes: 2500 },
      { name: 'sidecar', cpuMilli: 50, memoryBytes: 500 }
    ]);
  });
});

describe('topN', () => {
  const p1 = [{ at: 1000, cpuMilli: 100, memoryBytes: 5000 }];
  const p2 = [{ at: 1000, cpuMilli: 300, memoryBytes: 2000 }];
  const p3 = [{ at: 1000, cpuMilli: 200, memoryBytes: 8000 }];

  it('ranks by latest CPU descending', () => {
    const result = topN([p1, p2, p3], 2, 'cpu');
    expect(result).toEqual([p2, p3]);
  });

  it('ranks by latest memory descending', () => {
    const result = topN([p1, p2, p3], 2, 'memory');
    expect(result).toEqual([p3, p1]);
  });

  it('handles keyed items preserving caller object structure', () => {
    const items = [
      { key: 'pod-1', series: p1 },
      { key: 'pod-2', series: p2 },
      { key: 'pod-3', series: p3 }
    ];
    const result = topN(items, 2, 'cpu');
    expect(result.map(r => r.key)).toEqual(['pod-2', 'pod-3']);
  });

  it('returns empty array when n <= 0', () => {
    expect(topN([p1, p2], 0, 'cpu')).toEqual([]);
    expect(topN([p1, p2], -1, 'cpu')).toEqual([]);
  });
});

describe('rangeOf', () => {
  const series = [
    { at: 10_000, cpuMilli: 10, memoryBytes: 100 },
    { at: 20_000, cpuMilli: 20, memoryBytes: 200 },
    { at: 30_000, cpuMilli: 30, memoryBytes: 300 },
    { at: 40_000, cpuMilli: 40, memoryBytes: 400 },
    { at: 50_000, cpuMilli: 50, memoryBytes: 500 }
  ];

  it('filters samples within the time window ending at now', () => {
    // 20 seconds window ending at 45_000 => [25_000, 45_000]
    const ranged = rangeOf(series, 20_000, 45_000);
    expect(ranged.map(s => s.at)).toEqual([30_000, 40_000]);
  });

  it('defaults now to the latest sample in the series if omitted', () => {
    // Latest is 50_000. 20_000 ms window => [30_000, 50_000]
    const ranged = rangeOf(series, 20_000);
    expect(ranged.map(s => s.at)).toEqual([30_000, 40_000, 50_000]);
  });

  it('returns empty array for empty series or ms <= 0', () => {
    expect(rangeOf([], 10_000)).toEqual([]);
    expect(rangeOf(series, 0)).toEqual([]);
    expect(rangeOf(series, -100)).toEqual([]);
  });
});
