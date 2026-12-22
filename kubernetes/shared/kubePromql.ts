import type {
  KubePromProvider,
  KubePromRange,
  KubePromSeriesKey,
  KubePromTarget
} from '@ext/kubernetes/shared/types';

export const KUBE_PROM_PROVIDERS: readonly KubePromProvider[] = [
  'auto',
  'helm-14',
  'helm',
  'lens',
  'prometheus-operator',
  'stacklight'
] as const;

export const KUBE_PROM_RANGES: readonly KubePromRange[] = [
  '1h',
  '2h',
  '4h',
  '24h',
  '48h',
  '1w',
  '1mo',
  '2mo'
] as const;

/** RFC 1123 DNS subdomain label: lowercase alphanumeric, hyphens, dots; length 1..253. */
export const DNS_NAME_PATTERN = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

/** Path prefix: starts with `/`, alphanumeric plus `._~-`, no spaces, no `..`. */
export const PATH_PREFIX_PATTERN = /^(\/[A-Za-z0-9._~-]+)*$/;

export function normalizePathPrefix(prefix: unknown): string {
  if (prefix === undefined || prefix === null) return '';
  let p = String(prefix).trim();
  p = p.replace(/\/+$/, '');
  if (p === '' || p === '/') return '';
  return p;
}

export function assertDnsName(name: unknown, label = 'name'): asserts name is string {
  if (typeof name !== 'string' || !DNS_NAME_PATTERN.test(name)) {
    throw new Error(`That is not a valid ${label}.`);
  }
}

export function assertPodsList(pods: unknown): asserts pods is string[] {
  if (!Array.isArray(pods) || pods.length < 1 || pods.length > 500) {
    throw new Error('Expected between 1 and 500 pod names.');
  }
  for (const pod of pods) {
    assertDnsName(pod, 'pod');
  }
}

export function assertPathPrefix(prefix: unknown): asserts prefix is string | undefined {
  if (prefix === undefined || prefix === '') return;
  const normalized = normalizePathPrefix(prefix);
  if (normalized === '') return;
  if (!PATH_PREFIX_PATTERN.test(normalized) || normalized.includes('..')) {
    throw new Error(`Invalid pathPrefix "${String(prefix)}".`);
  }
}

export function assertProvider(provider: unknown): asserts provider is KubePromProvider {
  if (typeof provider !== 'string' || !KUBE_PROM_PROVIDERS.includes(provider as KubePromProvider)) {
    throw new Error(`Unknown Prometheus provider "${String(provider)}".`);
  }
}

export function assertRange(range: unknown): asserts range is KubePromRange {
  if (typeof range !== 'string' || !KUBE_PROM_RANGES.includes(range as KubePromRange)) {
    throw new Error(`Unknown range "${String(range)}".`);
  }
}

export function assertTarget(target: unknown): asserts target is KubePromTarget {
  if (!target || typeof target !== 'object') {
    throw new Error('That is not a target.');
  }
  const t = target as Record<string, unknown>;
  if (t.kind === 'pods') {
    assertDnsName(t.namespace, 'namespace');
    assertPodsList(t.pods);
  } else if (t.kind === 'namespace') {
    assertDnsName(t.namespace, 'namespace');
  } else if (t.kind === 'node') {
    assertDnsName(t.node, 'node');
  } else {
    throw new Error('That is not a target.');
  }
}

/** Escape backslash and double quote inside PromQL string literal. */
export function promString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** Escape regex metacharacters for PromQL regex matchers. */
export function promRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const HOUR = 3600;
const RANGE_SECONDS: Record<KubePromRange, number> = {
  '1h': HOUR,
  '2h': 2 * HOUR,
  '4h': 4 * HOUR,
  '24h': 24 * HOUR,
  '48h': 48 * HOUR,
  '1w': 7 * 24 * HOUR,
  '1mo': 30 * 24 * HOUR,
  '2mo': 60 * 24 * HOUR
};

export function rangeSeconds(range: KubePromRange): number {
  return RANGE_SECONDS[range] ?? HOUR;
}

export function rangeStep(range: KubePromRange | number): number {
  const sec = typeof range === 'number' ? range : rangeSeconds(range);
  return Math.max(15, Math.floor(sec / 60));
}

/**
 * The window a `rate()` looks back over for a chart with this step. Five minutes is right while a step is shorter than that;
 * on a week or two months a step is hours or days, and a 5-minute rate sampled once a step is one noisy moment per step, so the
 * window grows to the step and each point is the average rate over the time it stands for.
 */
export function rateWindow(stepSec: number): string {
  return stepSec <= 300 ? '5m' : `${stepSec}s`;
}

export function seriesKeysForTarget(target: KubePromTarget): KubePromSeriesKey[] {
  if (target.kind === 'node') {
    return [
      'cpu.usage',
      'cpu.requests',
      'cpu.limits',
      'cpu.allocatable',
      'memory.usage',
      'memory.requests',
      'memory.limits',
      'memory.allocatable',
      'network.rx',
      'network.tx',
      'filesystem.usage',
      'filesystem.limit'
    ];
  }
  return [
    'cpu.usage',
    'cpu.requests',
    'cpu.limits',
    'memory.usage',
    'memory.requests',
    'memory.limits',
    'network.rx',
    'network.tx',
    'filesystem.usage',
    'filesystem.limit'
  ];
}

export interface PromqlCandidateOptions {
  /** The `rate()` window (`rateWindow(step)`); the default `5m` (and `2m` for network) when absent. */
  rateWindow?: string;
  filterEmptyContainers?: boolean;
  nodeInternalIp?: string;
}

export function promqlCandidates(
  target: KubePromTarget,
  key: KubePromSeriesKey,
  options: PromqlCandidateOptions = {}
): string[] {
  return withRateWindow(candidatesFor(target, key, options), options.rateWindow);
}

function withRateWindow(queries: string[], window: string | undefined): string[] {
  return window ? queries.map(q => q.replace(/\[(?:5m|2m)\]/g, `[${window}]`)) : queries;
}

function candidatesFor(
  target: KubePromTarget,
  key: KubePromSeriesKey,
  options: PromqlCandidateOptions
): string[] {
  assertTarget(target);

  const cadvisorFilter = options.filterEmptyContainers
    ? 'container!="",container!="POD",image!=""'
    : 'container!="",container!="POD"';

  if (target.kind === 'pods') {
    const ns = promString(target.namespace);
    const podRegex = target.pods.map(p => promString(promRegex(p))).join('|');
    const nsSel = `namespace="${ns}"`;
    const podSel = `pod=~"${podRegex}"`;
    const podNameSel = `pod_name=~"${podRegex}"`;

    switch (key) {
      case 'cpu.usage':
        return [
          `node_namespace_pod_container:container_cpu_usage_seconds_total:sum_irate{${nsSel},${podSel}}`,
          `sum(node_namespace_pod_container:container_cpu_usage_seconds_total:sum_irate{${nsSel},${podSel}})`,
          `sum(rate(container_cpu_usage_seconds_total{${nsSel},${podSel},${cadvisorFilter}}[5m]))`,
          `sum(rate(container_cpu_usage_seconds_total{${nsSel},${podNameSel},${cadvisorFilter}}[5m]))`
        ];
      case 'cpu.requests':
        return [
          `sum(kube_pod_container_resource_requests{${nsSel},${podSel},resource="cpu"})`,
          `sum(kube_pod_container_resource_requests{${nsSel},${podNameSel},resource="cpu"})`
        ];
      case 'cpu.limits':
        return [
          `sum(kube_pod_container_resource_limits{${nsSel},${podSel},resource="cpu"})`,
          `sum(kube_pod_container_resource_limits{${nsSel},${podNameSel},resource="cpu"})`
        ];
      case 'memory.usage':
        return [
          `node_namespace_pod_container:container_memory_working_set_bytes{${nsSel},${podSel}}`,
          `sum(node_namespace_pod_container:container_memory_working_set_bytes{${nsSel},${podSel}})`,
          `sum(container_memory_working_set_bytes{${nsSel},${podSel},${cadvisorFilter}})`,
          `sum(container_memory_working_set_bytes{${nsSel},${podNameSel},${cadvisorFilter}})`
        ];
      case 'memory.requests':
        return [
          `sum(kube_pod_container_resource_requests{${nsSel},${podSel},resource="memory"})`,
          `sum(kube_pod_container_resource_requests{${nsSel},${podNameSel},resource="memory"})`
        ];
      case 'memory.limits':
        return [
          `sum(kube_pod_container_resource_limits{${nsSel},${podSel},resource="memory"})`,
          `sum(kube_pod_container_resource_limits{${nsSel},${podNameSel},resource="memory"})`
        ];
      case 'network.rx':
        return [
          `sum(rate(container_network_receive_bytes_total{${nsSel},${podSel}}[5m]))`,
          `sum(rate(container_network_receive_bytes_total{${nsSel},${podNameSel}}[5m]))`,
          `sum(rate(container_network_receive_bytes_total{${nsSel},${podSel}}[2m]))`,
          `sum(rate(container_network_receive_bytes_total{${nsSel},${podNameSel}}[2m]))`
        ];
      case 'network.tx':
        return [
          `sum(rate(container_network_transmit_bytes_total{${nsSel},${podSel}}[5m]))`,
          `sum(rate(container_network_transmit_bytes_total{${nsSel},${podNameSel}}[5m]))`,
          `sum(rate(container_network_transmit_bytes_total{${nsSel},${podSel}}[2m]))`,
          `sum(rate(container_network_transmit_bytes_total{${nsSel},${podNameSel}}[2m]))`
        ];
      case 'filesystem.usage':
        return [
          `sum(container_fs_usage_bytes{${nsSel},${podSel},${cadvisorFilter}})`,
          `sum(container_fs_usage_bytes{${nsSel},${podNameSel},${cadvisorFilter}})`,
          // Some kubelets (k3s) label the pod's filesystem series without a container.
          `sum(container_fs_usage_bytes{${nsSel},${podSel}})`
        ];
      case 'filesystem.limit':
        return [
          `sum(container_fs_limit_bytes{${nsSel},${podSel},${cadvisorFilter}})`,
          `sum(container_fs_limit_bytes{${nsSel},${podNameSel},${cadvisorFilter}})`,
          `sum(container_fs_limit_bytes{${nsSel},${podSel}})`
        ];
      default:
        return [];
    }
  }

  if (target.kind === 'namespace') {
    const ns = promString(target.namespace);
    const nsSel = `namespace="${ns}"`;

    switch (key) {
      case 'cpu.usage':
        return [
          `node_namespace_pod_container:container_cpu_usage_seconds_total:sum_irate{${nsSel}}`,
          `sum(node_namespace_pod_container:container_cpu_usage_seconds_total:sum_irate{${nsSel}})`,
          `sum(rate(container_cpu_usage_seconds_total{${nsSel},${cadvisorFilter}}[5m]))`
        ];
      case 'cpu.requests':
        return [`sum(kube_pod_container_resource_requests{${nsSel},resource="cpu"})`];
      case 'cpu.limits':
        return [`sum(kube_pod_container_resource_limits{${nsSel},resource="cpu"})`];
      case 'memory.usage':
        return [
          `node_namespace_pod_container:container_memory_working_set_bytes{${nsSel}}`,
          `sum(node_namespace_pod_container:container_memory_working_set_bytes{${nsSel}})`,
          `sum(container_memory_working_set_bytes{${nsSel},${cadvisorFilter}})`
        ];
      case 'memory.requests':
        return [`sum(kube_pod_container_resource_requests{${nsSel},resource="memory"})`];
      case 'memory.limits':
        return [`sum(kube_pod_container_resource_limits{${nsSel},resource="memory"})`];
      case 'network.rx':
        return [
          `sum(rate(container_network_receive_bytes_total{${nsSel}}[5m]))`,
          `sum(rate(container_network_receive_bytes_total{${nsSel}}[2m]))`
        ];
      case 'network.tx':
        return [
          `sum(rate(container_network_transmit_bytes_total{${nsSel}}[5m]))`,
          `sum(rate(container_network_transmit_bytes_total{${nsSel}}[2m]))`
        ];
      case 'filesystem.usage':
        return [`sum(container_fs_usage_bytes{${nsSel},${cadvisorFilter}})`];
      case 'filesystem.limit':
        return [`sum(container_fs_limit_bytes{${nsSel},${cadvisorFilter}})`];
      default:
        return [];
    }
  }

  if (target.kind === 'node') {
    const nodeStr = promString(target.node);
    const nodeRegex = promString(promRegex(target.node));

    switch (key) {
      case 'cpu.usage': {
        // The whole node first, as `kubectl top node` and the cluster Overview read it (the host's own CPU); what the
        // containers add up to is the fallback for a cluster without node-exporter, and is labelled as such.
        const list: string[] = [];
        if (options.nodeInternalIp) {
          const ipRegex = promString(promRegex(options.nodeInternalIp));
          list.push(
            `sum(rate(node_cpu_seconds_total{instance=~"${ipRegex}(:[0-9]+)?",mode!="idle"}[5m]))`
          );
        }
        list.push(
          `sum(rate(node_cpu_seconds_total{instance=~"${nodeRegex}(:[0-9]+)?",mode!="idle"}[5m]))`,
          `sum(rate(node_cpu_seconds_total{node="${nodeStr}",mode!="idle"}[5m]))`,
          `sum(rate(node_cpu_seconds_total{kubernetes_node="${nodeStr}",mode!="idle"}[5m]))`,
          `instance:node_cpu_utilisation:rate5m{node="${nodeStr}"} * instance:node_num_cpu:sum{node="${nodeStr}"}`,
          `sum(rate(container_cpu_usage_seconds_total{node="${nodeStr}",${cadvisorFilter}}[5m]))`,
          `sum(rate(container_cpu_usage_seconds_total{instance=~"${nodeRegex}(:[0-9]+)?",${cadvisorFilter}}[5m]))`
        );
        return list;
      }
      case 'cpu.requests':
        return [
          `sum(kube_pod_container_resource_requests{node="${nodeStr}",resource="cpu"})`,
          `sum(kube_pod_container_resource_requests{node=~"^${nodeRegex}.*",resource="cpu"})`,
          `sum(kube_pod_container_resource_requests{resource="cpu"} * on(pod, namespace) group_left(node) kube_pod_info{node="${nodeStr}"})`,
          `sum(kube_pod_container_resource_requests{kubernetes_node="${nodeStr}",resource="cpu"})`
        ];
      case 'cpu.limits':
        return [
          `sum(kube_pod_container_resource_limits{node="${nodeStr}",resource="cpu"})`,
          `sum(kube_pod_container_resource_limits{node=~"^${nodeRegex}.*",resource="cpu"})`,
          `sum(kube_pod_container_resource_limits{resource="cpu"} * on(pod, namespace) group_left(node) kube_pod_info{node="${nodeStr}"})`,
          `sum(kube_pod_container_resource_limits{kubernetes_node="${nodeStr}",resource="cpu"})`
        ];
      case 'cpu.allocatable':
        return [
          `kube_node_status_allocatable{node="${nodeStr}",resource="cpu"}`,
          `kube_node_status_allocatable{node=~"^${nodeRegex}.*",resource="cpu"}`,
          `kube_node_status_allocatable{kubernetes_node="${nodeStr}",resource="cpu"}`,
          `kube_node_status_capacity{node="${nodeStr}",resource="cpu"}`,
          `kube_node_status_capacity{node=~"^${nodeRegex}.*",resource="cpu"}`,
          `kube_node_status_capacity{kubernetes_node="${nodeStr}",resource="cpu"}`,
          `machine_cpu_cores{node="${nodeStr}"}`,
          `machine_cpu_cores{instance=~"${nodeRegex}(:\\d+)?"}`
        ];
      case 'memory.usage': {
        // The whole node first (MemTotal - MemAvailable, the host's own figure, close to `kubectl top node`); the sum of the
        // containers' working sets is the fallback for a cluster without node-exporter, and is labelled as such.
        const list: string[] = [];
        if (options.nodeInternalIp) {
          const ipRegex = promString(promRegex(options.nodeInternalIp));
          list.push(
            `node_memory_MemTotal_bytes{instance=~"${ipRegex}(:[0-9]+)?"} - node_memory_MemAvailable_bytes{instance=~"${ipRegex}(:[0-9]+)?"}`
          );
        }
        list.push(
          `node_memory_MemTotal_bytes{instance=~"${nodeRegex}(:[0-9]+)?"} - node_memory_MemAvailable_bytes{instance=~"${nodeRegex}(:[0-9]+)?"}`,
          `node_memory_MemTotal_bytes{node="${nodeStr}"} - node_memory_MemAvailable_bytes{node="${nodeStr}"}`,
          `node_memory_MemTotal_bytes{kubernetes_node="${nodeStr}"} - node_memory_MemAvailable_bytes{kubernetes_node="${nodeStr}"}`,
          `node_memory_MemTotal{node="${nodeStr}"} - node_memory_MemAvailable{node="${nodeStr}"}`,
          `instance:node_memory_utilisation:ratio{node="${nodeStr}"} * instance:node_memory_MemTotal_bytes:sum{node="${nodeStr}"}`,
          `sum(container_memory_working_set_bytes{node="${nodeStr}",${cadvisorFilter}})`,
          `sum(container_memory_working_set_bytes{instance=~"${nodeRegex}(:[0-9]+)?",${cadvisorFilter}})`
        );
        return list;
      }
      case 'memory.requests':
        return [
          `sum(kube_pod_container_resource_requests{node="${nodeStr}",resource="memory"})`,
          `sum(kube_pod_container_resource_requests{node=~"^${nodeRegex}.*",resource="memory"})`,
          `sum(kube_pod_container_resource_requests{resource="memory"} * on(pod, namespace) group_left(node) kube_pod_info{node="${nodeStr}"})`,
          `sum(kube_pod_container_resource_requests{kubernetes_node="${nodeStr}",resource="memory"})`
        ];
      case 'memory.limits':
        return [
          `sum(kube_pod_container_resource_limits{node="${nodeStr}",resource="memory"})`,
          `sum(kube_pod_container_resource_limits{node=~"^${nodeRegex}.*",resource="memory"})`,
          `sum(kube_pod_container_resource_limits{resource="memory"} * on(pod, namespace) group_left(node) kube_pod_info{node="${nodeStr}"})`,
          `sum(kube_pod_container_resource_limits{kubernetes_node="${nodeStr}",resource="memory"})`
        ];
      case 'memory.allocatable':
        return [
          `kube_node_status_allocatable{node="${nodeStr}",resource="memory"}`,
          `kube_node_status_allocatable{node=~"^${nodeRegex}.*",resource="memory"}`,
          `kube_node_status_allocatable{kubernetes_node="${nodeStr}",resource="memory"}`,
          `kube_node_status_capacity{node="${nodeStr}",resource="memory"}`,
          `kube_node_status_capacity{node=~"^${nodeRegex}.*",resource="memory"}`,
          `kube_node_status_capacity{kubernetes_node="${nodeStr}",resource="memory"}`,
          `node_memory_MemTotal_bytes{node="${nodeStr}"}`,
          `node_memory_MemTotal_bytes{instance=~"${nodeRegex}(:\\d+)?"}`,
          `machine_memory_bytes{node="${nodeStr}"}`
        ];
      case 'network.rx':
        return [
          `sum(rate(container_network_receive_bytes_total{node="${nodeStr}"}[5m]))`,
          `sum(rate(container_network_receive_bytes_total{instance=~"${nodeRegex}(:[0-9]+)?"}[5m]))`,
          `sum(rate(node_network_receive_bytes_total{instance=~"${nodeRegex}(:\\d+)?",device!="lo"}[5m]))`,
          `sum(rate(node_network_receive_bytes_total{node="${nodeStr}",device!="lo"}[5m]))`,
          `sum(rate(node_network_receive_bytes_total{kubernetes_node="${nodeStr}",device!="lo"}[5m]))`,
          `instance:node_network_receive_bytes_excluding_lo:rate5m{node="${nodeStr}"}`
        ];
      case 'network.tx':
        return [
          `sum(rate(container_network_transmit_bytes_total{node="${nodeStr}"}[5m]))`,
          `sum(rate(container_network_transmit_bytes_total{instance=~"${nodeRegex}(:[0-9]+)?"}[5m]))`,
          `sum(rate(node_network_transmit_bytes_total{instance=~"${nodeRegex}(:\\d+)?",device!="lo"}[5m]))`,
          `sum(rate(node_network_transmit_bytes_total{node="${nodeStr}",device!="lo"}[5m]))`,
          `sum(rate(node_network_transmit_bytes_total{kubernetes_node="${nodeStr}",device!="lo"}[5m]))`,
          `instance:node_network_transmit_bytes_excluding_lo:rate5m{node="${nodeStr}"}`
        ];
      case 'filesystem.usage':
        return [
          `sum(container_fs_usage_bytes{node="${nodeStr}",${cadvisorFilter}})`,
          `sum(node_filesystem_size_bytes{instance=~"${nodeRegex}(:\\d+)?",fstype!~"tmpfs|overlay"}) - sum(node_filesystem_free_bytes{instance=~"${nodeRegex}(:\\d+)?",fstype!~"tmpfs|overlay"})`,
          `sum(node_filesystem_size_bytes{node="${nodeStr}",fstype!~"tmpfs|overlay"}) - sum(node_filesystem_free_bytes{node="${nodeStr}",fstype!~"tmpfs|overlay"})`,
          `sum(node_filesystem_size_bytes{kubernetes_node="${nodeStr}",fstype!~"tmpfs|overlay"}) - sum(node_filesystem_free_bytes{kubernetes_node="${nodeStr}",fstype!~"tmpfs|overlay"})`
        ];
      case 'filesystem.limit':
        return [
          `sum(container_fs_limit_bytes{node="${nodeStr}",${cadvisorFilter}})`,
          `sum(node_filesystem_size_bytes{instance=~"${nodeRegex}(:\\d+)?",fstype!~"tmpfs|overlay"})`,
          `sum(node_filesystem_size_bytes{node="${nodeStr}",fstype!~"tmpfs|overlay"})`,
          `sum(node_filesystem_size_bytes{kubernetes_node="${nodeStr}",fstype!~"tmpfs|overlay"})`
        ];
      default:
        return [];
    }
  }

  return [];
}

export function promqlPerPodCandidates(
  target: KubePromTarget,
  metric: 'cpu' | 'memory',
  options: PromqlCandidateOptions = {}
): string[] {
  return withRateWindow(perPodFor(target, metric, options), options.rateWindow);
}

function perPodFor(
  target: KubePromTarget,
  metric: 'cpu' | 'memory',
  options: PromqlCandidateOptions
): string[] {
  assertTarget(target);
  const cadvisorFilter = options.filterEmptyContainers
    ? 'container!="",container!="POD",image!=""'
    : 'container!="",container!="POD"';

  if (target.kind === 'pods') {
    if (target.pods.length < 2) return [];
    const ns = promString(target.namespace);
    const podRegex = target.pods.map(p => promString(promRegex(p))).join('|');
    const nsSel = `namespace="${ns}"`;
    const podSel = `pod=~"${podRegex}"`;
    const podNameSel = `pod_name=~"${podRegex}"`;

    if (metric === 'cpu') {
      return [
        `sum by (pod) (node_namespace_pod_container:container_cpu_usage_seconds_total:sum_irate{${nsSel},${podSel}})`,
        `sum by (pod) (rate(container_cpu_usage_seconds_total{${nsSel},${podSel},${cadvisorFilter}}[5m]))`,
        `sum by (pod) (rate(container_cpu_usage_seconds_total{${nsSel},${podNameSel},${cadvisorFilter}}[5m]))`
      ];
    }
    if (metric === 'memory') {
      return [
        `sum by (pod) (node_namespace_pod_container:container_memory_working_set_bytes{${nsSel},${podSel}})`,
        `sum by (pod) (container_memory_working_set_bytes{${nsSel},${podSel},${cadvisorFilter}})`,
        `sum by (pod) (container_memory_working_set_bytes{${nsSel},${podNameSel},${cadvisorFilter}})`
      ];
    }
    return [];
  }

  if (target.kind === 'namespace') {
    const ns = promString(target.namespace);
    const nsSel = `namespace="${ns}"`;

    if (metric === 'cpu') {
      return [
        `sum by (pod) (node_namespace_pod_container:container_cpu_usage_seconds_total:sum_irate{${nsSel}})`,
        `sum by (pod) (rate(container_cpu_usage_seconds_total{${nsSel},${cadvisorFilter}}[5m]))`
      ];
    }
    if (metric === 'memory') {
      return [
        `sum by (pod) (node_namespace_pod_container:container_memory_working_set_bytes{${nsSel}})`,
        `sum by (pod) (container_memory_working_set_bytes{${nsSel},${cadvisorFilter}})`
      ];
    }
    return [];
  }

  return [];
}

/**
 * The stacked chart draws at most this many series (the chart kit's cap and its palette): a pod stack keeps the busiest
 * `MAX_STACKED_SERIES - 1` pods and folds the rest into one `others` series, so the sum of what is drawn is the sum of the pods.
 */
export const MAX_STACKED_SERIES = 8;

export function aggregateTopPods(
  podSeries: Map<string, Map<number, number>>,
  times: number[]
): Record<string, Array<number | null>> {
  if (times.length === 0 || podSeries.size === 0) return {};

  const podLatest: Array<{ pod: string; latest: number }> = [];
  for (const [pod, valMap] of podSeries.entries()) {
    let latest = -Infinity;
    for (let i = times.length - 1; i >= 0; i--) {
      const sec = Math.floor(times[i] / 1000);
      const v = valMap.get(sec);
      if (v !== undefined && Number.isFinite(v)) {
        latest = v;
        break;
      }
    }
    podLatest.push({ pod, latest });
  }

  podLatest.sort((a, b) => b.latest - a.latest || a.pod.localeCompare(b.pod));

  const result: Record<string, Array<number | null>> = {};

  if (podLatest.length <= MAX_STACKED_SERIES) {
    for (const { pod } of podLatest) {
      const valMap = podSeries.get(pod);
      result[pod] = times.map(tsMs => {
        const sec = Math.floor(tsMs / 1000);
        const v = valMap?.get(sec);
        return v !== undefined && Number.isFinite(v) ? v : null;
      });
    }
    return result;
  }

  const top = podLatest.slice(0, MAX_STACKED_SERIES - 1);
  const rest = podLatest.slice(MAX_STACKED_SERIES - 1);

  for (const { pod } of top) {
    const valMap = podSeries.get(pod);
    result[pod] = times.map(tsMs => {
      const sec = Math.floor(tsMs / 1000);
      const v = valMap?.get(sec);
      return v !== undefined && Number.isFinite(v) ? v : null;
    });
  }

  const restMaps = rest.map(r => podSeries.get(r.pod)).filter(Boolean) as Array<
    Map<number, number>
  >;
  const othersSeries: Array<number | null> = new Array(times.length);

  for (let i = 0; i < times.length; i++) {
    const sec = Math.floor(times[i] / 1000);
    let sum = 0;
    let hasVal = false;
    for (const m of restMaps) {
      const v = m.get(sec);
      if (v !== undefined && Number.isFinite(v)) {
        sum += v;
        hasVal = true;
      }
    }
    othersSeries[i] = hasVal ? sum : null;
  }

  result['others'] = othersSeries;
  return result;
}

/**
 * What a node's usage query measures: the whole node (node-exporter, the host's own figure) or only what its containers
 * add up to (cAdvisor). The panel says which, because the two differ (a node uses memory its containers do not).
 */
export function nodeUsageBasis(promql: string): 'node' | 'containers' {
  return /container_(memory|cpu)_/.test(promql) ? 'containers' : 'node';
}
