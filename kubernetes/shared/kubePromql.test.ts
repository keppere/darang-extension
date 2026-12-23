import { describe, it, expect } from 'vitest';
import {
  aggregateTopPods,
  MAX_STACKED_SERIES,
  assertDnsName,
  assertPathPrefix,
  assertPodsList,
  assertProvider,
  assertRange,
  assertTarget,
  nodeUsageBasis,
  normalizePathPrefix,
  promRegex,
  promString,
  promqlCandidates,
  promqlPerPodCandidates,
  rateWindow,
  rangeSeconds,
  rangeStep,
  seriesKeysForTarget
} from './kubePromql';
import type { KubePromTarget } from '@ext/kubernetes/shared/types';

describe('kubePromql validators and escapers', () => {
  it('accepts valid RFC 1123 DNS names', () => {
    expect(() => assertDnsName('default')).not.toThrow();
    expect(() => assertDnsName('kube-system')).not.toThrow();
    expect(() => assertDnsName('prometheus-k8s.monitoring')).not.toThrow();
    expect(() => assertDnsName('a')).not.toThrow();
    expect(() => assertDnsName('0')).not.toThrow();
  });

  it('refuses hostile names with quotes, backslashes, braces, or uppercase', () => {
    expect(() => assertDnsName('default"')).toThrow(/not a valid/);
    expect(() => assertDnsName('default\\')).toThrow(/not a valid/);
    expect(() => assertDnsName('default}')).toThrow(/not a valid/);
    expect(() => assertDnsName('default{')).toThrow(/not a valid/);
    expect(() => assertDnsName('Default')).toThrow(/not a valid/);
    expect(() => assertDnsName('bad name')).toThrow(/not a valid/);
    expect(() => assertDnsName('-bad')).toThrow(/not a valid/);
    expect(() => assertDnsName('')).toThrow(/not a valid/);
  });

  it('validates pod lists and limits', () => {
    expect(() => assertPodsList(['pod-1', 'pod-2'])).not.toThrow();
    expect(() => assertPodsList([])).toThrow(/Expected between 1 and 500/);
    expect(() => assertPodsList(new Array(501).fill('pod'))).toThrow(/Expected between 1 and 500/);
    expect(() => assertPodsList(['valid-1', 'invalid"quote'])).toThrow(/not a valid/);
  });

  it('normalizes and validates pathPrefix strictly', () => {
    expect(normalizePathPrefix(undefined)).toBe('');
    expect(normalizePathPrefix('')).toBe('');
    expect(normalizePathPrefix('   ')).toBe('');
    expect(normalizePathPrefix('/')).toBe('');
    expect(normalizePathPrefix('///')).toBe('');
    expect(normalizePathPrefix('  /prom/  ')).toBe('/prom');
    expect(normalizePathPrefix('/sub/path/')).toBe('/sub/path');

    expect(() => assertPathPrefix(undefined)).not.toThrow();
    expect(() => assertPathPrefix('')).not.toThrow();
    expect(() => assertPathPrefix('/prometheus')).not.toThrow();
    expect(() => assertPathPrefix('/sub/path_1-2')).not.toThrow();
    expect(() => assertPathPrefix('  /prom/ ')).not.toThrow();
    expect(() => assertPathPrefix('/')).not.toThrow();

    expect(() => assertPathPrefix('/..')).toThrow(/Invalid pathPrefix/);
    expect(() => assertPathPrefix('/foo/../bar')).toThrow(/Invalid pathPrefix/);
    expect(() => assertPathPrefix('/path?query=1')).toThrow(/Invalid pathPrefix/);
    expect(() => assertPathPrefix('/with space')).toThrow(/Invalid pathPrefix/);
  });

  it('validates provider and range enums', () => {
    expect(() => assertProvider('auto')).not.toThrow();
    expect(() => assertProvider('prometheus-operator')).not.toThrow();
    expect(() => assertProvider('helm')).not.toThrow();
    expect(() => assertProvider('unknown-provider')).toThrow(/Unknown Prometheus provider/);

    for (const range of ['1h', '2h', '4h', '24h', '48h', '1w', '1mo', '2mo']) {
      expect(() => assertRange(range)).not.toThrow();
    }
    expect(() => assertRange('6h')).toThrow(/Unknown range/);
    expect(() => assertRange('3mo')).toThrow(/Unknown range/);
  });

  it('validates targets', () => {
    expect(() => assertTarget({ kind: 'pods', namespace: 'prod', pods: ['web-1'] })).not.toThrow();
    expect(() => assertTarget({ kind: 'namespace', namespace: 'prod' })).not.toThrow();
    expect(() => assertTarget({ kind: 'node', node: 'node-worker-1' })).not.toThrow();

    expect(() => assertTarget({ kind: 'invalid' } as never)).toThrow(/not a target/);
    expect(() => assertTarget({ kind: 'pods', namespace: 'Bad', pods: ['p'] })).toThrow(
      /not a valid/
    );
    expect(() => assertTarget({ kind: 'pods', namespace: 'good', pods: [] })).toThrow(
      /Expected between 1 and 500/
    );
    expect(() => assertTarget({ kind: 'node', node: 'worker.node"1' })).toThrow(/not a valid/);
  });

  it('escapes strings and regexes for PromQL safely', () => {
    expect(promString('simple')).toBe('simple');
    expect(promString('with\\backslash')).toBe('with\\\\backslash');
    expect(promString('with"quote')).toBe('with\\"quote');

    expect(promRegex('node.1')).toBe('node\\.1');
    expect(promRegex('pod[0]+')).toBe('pod\\[0\\]\\+');
  });

  it('calculates range seconds and steps', () => {
    expect(rangeSeconds('1h')).toBe(3600);
    expect(rangeSeconds('4h')).toBe(14400);
    expect(rangeSeconds('24h')).toBe(86400);
    expect(rangeSeconds('48h')).toBe(172800);
    expect(rangeSeconds('1w')).toBe(604800);
    expect(rangeSeconds('1mo')).toBe(2592000);
    expect(rangeSeconds('2mo')).toBe(5184000);

    expect(rangeStep('1h')).toBe(60);
    expect(rangeStep('4h')).toBe(240);
    expect(rangeStep('24h')).toBe(1440);
    // Two months is 60 points a day apart, well under Prometheus's 11,000 points per series.
    expect(rangeStep('2mo')).toBe(86400);
    // Minimum 15s
    expect(rangeStep(300)).toBe(15);
  });
});

describe('kubePromql queries for each target', () => {
  it('generates expected queries for pods target with cAdvisor double-counting prevention', () => {
    const target: KubePromTarget = {
      kind: 'pods',
      namespace: 'shop',
      pods: ['web-1', 'web-2']
    };
    const keys = seriesKeysForTarget(target);
    expect(keys).not.toContain('cpu.allocatable');
    expect(keys).not.toContain('memory.allocatable');

    const queries: Record<string, string[]> = {};
    for (const key of keys) {
      queries[key] = promqlCandidates(target, key, { filterEmptyContainers: true });
    }
    expect(queries).toMatchSnapshot();
  });

  it('generates expected queries for pods without filterEmptyContainers', () => {
    const target: KubePromTarget = {
      kind: 'pods',
      namespace: 'default',
      pods: ['app-1']
    };
    const cpuQueries = promqlCandidates(target, 'cpu.usage', { filterEmptyContainers: false });
    expect(cpuQueries[2]).toBe(
      'sum(rate(container_cpu_usage_seconds_total{namespace="default",pod=~"app-1",container!="",container!="POD"}[5m]))'
    );
  });

  it('generates expected queries for namespace target', () => {
    const target: KubePromTarget = {
      kind: 'namespace',
      namespace: 'monitoring'
    };
    const keys = seriesKeysForTarget(target);
    const queries: Record<string, string[]> = {};
    for (const key of keys) {
      queries[key] = promqlCandidates(target, key);
    }
    expect(queries).toMatchSnapshot();
  });

  it('generates expected node ladder queries including internal IP', () => {
    const target: KubePromTarget = {
      kind: 'node',
      node: 'k8s-node-1'
    };
    const cpuQueries = promqlCandidates(target, 'cpu.usage', {
      nodeInternalIp: '192.168.1.10'
    });
    // The whole node first (node-exporter with the internal IP, then with the node name), cAdvisor last.
    expect(cpuQueries[0]).toBe(
      'sum(rate(node_cpu_seconds_total{instance=~"192\\\\.168\\\\.1\\\\.10(:[0-9]+)?",mode!="idle"}[5m]))'
    );
    expect(cpuQueries[1]).toBe(
      'sum(rate(node_cpu_seconds_total{instance=~"k8s-node-1(:[0-9]+)?",mode!="idle"}[5m]))'
    );
    expect(cpuQueries.at(-2)).toBe(
      'sum(rate(container_cpu_usage_seconds_total{node="k8s-node-1",container!="",container!="POD"}[5m]))'
    );
    expect(cpuQueries.at(-1)).toBe(
      'sum(rate(container_cpu_usage_seconds_total{instance=~"k8s-node-1(:[0-9]+)?",container!="",container!="POD"}[5m]))'
    );

    const memQueries = promqlCandidates(target, 'memory.usage', {
      nodeInternalIp: '192.168.1.10'
    });
    expect(memQueries[0]).toBe(
      'node_memory_MemTotal_bytes{instance=~"192\\\\.168\\\\.1\\\\.10(:[0-9]+)?"} - node_memory_MemAvailable_bytes{instance=~"192\\\\.168\\\\.1\\\\.10(:[0-9]+)?"}'
    );
    expect(memQueries.at(-2)).toBe(
      'sum(container_memory_working_set_bytes{node="k8s-node-1",container!="",container!="POD"})'
    );
    // What each measures is told apart, so the panel can say which one it drew.
    expect(nodeUsageBasis(memQueries[0])).toBe('node');
    expect(nodeUsageBasis(memQueries.at(-1)!)).toBe('containers');
    expect(nodeUsageBasis(cpuQueries[0])).toBe('node');
    expect(nodeUsageBasis(cpuQueries.at(-1)!)).toBe('containers');
  });

  it('refuses hostile characters before constructing queries', () => {
    const hostileTarget = {
      kind: 'pods',
      namespace: 'ns"evil',
      pods: ['pod-1']
    } as unknown as KubePromTarget;
    expect(() => promqlCandidates(hostileTarget, 'cpu.usage')).toThrow(/not a valid/);
  });
});

describe('promqlPerPodCandidates and aggregateTopPods', () => {
  it('generates per-pod grouped candidates for multi-pod targets', () => {
    const target: KubePromTarget = {
      kind: 'pods',
      namespace: 'default',
      pods: ['web-1', 'web-2']
    };
    const cpu = promqlPerPodCandidates(target, 'cpu');
    expect(cpu.length).toBeGreaterThan(0);
    expect(cpu[0]).toContain('sum by (pod)');

    const mem = promqlPerPodCandidates(target, 'memory');
    expect(mem.length).toBeGreaterThan(0);
    expect(mem[0]).toContain('sum by (pod)');
  });

  it('returns empty per-pod candidates for single pod or node target', () => {
    const singlePod: KubePromTarget = {
      kind: 'pods',
      namespace: 'default',
      pods: ['web-1']
    };
    expect(promqlPerPodCandidates(singlePod, 'cpu')).toEqual([]);
    expect(promqlPerPodCandidates(singlePod, 'memory')).toEqual([]);

    const nodeTarget: KubePromTarget = {
      kind: 'node',
      node: 'node-1'
    };
    expect(promqlPerPodCandidates(nodeTarget, 'cpu')).toEqual([]);
    expect(promqlPerPodCandidates(nodeTarget, 'memory')).toEqual([]);
  });

  it('generates per-pod candidates for namespace target', () => {
    const nsTarget: KubePromTarget = {
      kind: 'namespace',
      namespace: 'production'
    };
    const cpu = promqlPerPodCandidates(nsTarget, 'cpu');
    expect(cpu[0]).toContain('sum by (pod)');
    expect(cpu[0]).toContain('namespace="production"');
  });

  it('aggregates up to 8 pods directly without others entry', () => {
    const times = [1000, 2000, 3000];
    const podSeries = new Map<string, Map<number, number>>();
    podSeries.set(
      'pod-a',
      new Map([
        [1, 0.5],
        [2, 0.6],
        [3, 0.7]
      ])
    );
    podSeries.set(
      'pod-b',
      new Map([
        [1, 0.1],
        [2, 0.2],
        [3, 0.3]
      ])
    );

    const agg = aggregateTopPods(podSeries, times);
    expect(Object.keys(agg)).toEqual(['pod-a', 'pod-b']);
    expect(agg['pod-a']).toEqual([0.5, 0.6, 0.7]);
    expect(agg['pod-b']).toEqual([0.1, 0.2, 0.3]);
    expect(agg['others']).toBeUndefined();
  });

  it('keeps the 7 busiest pods by latest value and folds the rest into others (8 series in all)', () => {
    const times = [1000, 2000];
    const podSeries = new Map<string, Map<number, number>>();
    // Create 15 pods with latest values 1..15
    for (let i = 1; i <= 15; i++) {
      const name = `pod-${String(i).padStart(2, '0')}`;
      podSeries.set(
        name,
        new Map([
          [1, i * 10],
          [2, i * 10]
        ])
      );
    }

    const agg = aggregateTopPods(podSeries, times);
    const keys = Object.keys(agg);
    // 7 pods + 'others'
    expect(keys.length).toBe(MAX_STACKED_SERIES);
    expect(keys).toContain('others');
    // Top pods 15, 14, ..., 9 are the 7 kept
    expect(keys).toContain('pod-15');
    expect(keys).toContain('pod-09');
    expect(keys).not.toContain('pod-08');

    // Pods 1..8 folded into 'others': (1 + ... + 8) * 10 = 360 at both times
    expect(agg['others']).toEqual([360, 360]);
  });

  it('handles gaps in data properly (nulls)', () => {
    const times = [1000, 2000, 3000];
    const podSeries = new Map<string, Map<number, number>>();
    // pod-a missing point at t=2
    podSeries.set(
      'pod-a',
      new Map([
        [1, 0.5],
        [3, 0.7]
      ])
    );

    const agg = aggregateTopPods(podSeries, times);
    expect(agg['pod-a']).toEqual([0.5, null, 0.7]);
  });
});

describe('network queries', () => {
  it("carry no container filter: cAdvisor labels a pod's network series without a container, so the filter finds nothing", () => {
    const target: KubePromTarget = { kind: 'pods', namespace: 'shop', pods: ['web-1'] };
    for (const key of ['network.rx', 'network.tx'] as const) {
      for (const query of promqlCandidates(target, key)) expect(query).not.toContain('container!=');
    }
    expect(promqlCandidates({ kind: 'node', node: 'n1' }, 'network.rx')[0]).not.toContain(
      'container!='
    );
  });
});

describe('rate window', () => {
  it('is five minutes while a step is shorter, and the step beyond it', () => {
    expect(rateWindow(60)).toBe('5m');
    expect(rateWindow(300)).toBe('5m');
    expect(rateWindow(1440)).toBe('1440s');
    expect(rateWindow(86400)).toBe('86400s');
  });

  it('replaces every rate() window in the queries, so a week averages over its step', () => {
    const target: KubePromTarget = { kind: 'pods', namespace: 'shop', pods: ['web-1'] };
    const long = [
      ...promqlCandidates(target, 'cpu.usage', { rateWindow: '10080s' }),
      ...promqlCandidates(target, 'network.rx', { rateWindow: '10080s' }),
      ...promqlPerPodCandidates({ kind: 'namespace', namespace: 'shop' }, 'cpu', {
        rateWindow: '10080s'
      })
    ];
    expect(long.some(q => q.includes('[10080s]'))).toBe(true);
    for (const q of long) expect(q).not.toMatch(/\[(?:5m|2m)\]/);
    // Without one the defaults stay.
    expect(promqlCandidates(target, 'network.rx').some(q => q.includes('[2m]'))).toBe(true);
  });
});
