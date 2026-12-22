import type {
  KubeMetricCategory,
  KubeMetricsConfig,
  KubeMetricsSource,
  KubePromProvider
} from '@ext/kubernetes/shared/types';

export interface PrometheusProviderDef {
  id: KubePromProvider;
  label: string;
  namespace: string;
  service: string;
  port: number;
}

export const PROMETHEUS_PROVIDERS: PrometheusProviderDef[] = [
  { id: 'auto', label: 'Auto-detect Prometheus', namespace: '', service: '', port: 0 },
  {
    id: 'helm-14',
    label: 'Helm 14.x',
    namespace: 'monitoring',
    service: 'prometheus-stack-kube-prom-prometheus',
    port: 9090
  },
  { id: 'helm', label: 'Helm', namespace: 'monitoring', service: 'prometheus-server', port: 80 },
  { id: 'lens', label: 'Lens', namespace: 'lens-metrics', service: 'prometheus', port: 80 },
  {
    id: 'prometheus-operator',
    label: 'Prometheus Operator',
    namespace: 'monitoring',
    service: 'prometheus-k8s',
    port: 9090
  },
  {
    id: 'stacklight',
    label: 'Stacklight',
    namespace: 'stacklight',
    service: 'prometheus',
    port: 9090
  }
];

export const METRICS_SOURCE_OPTIONS: Array<{ value: KubeMetricsSource; label: string }> = [
  { value: 'auto', label: 'Automatic' },
  { value: 'prometheus', label: 'Prometheus' },
  { value: 'metrics-server', label: 'Kubernetes Metrics Server' },
  { value: 'none', label: 'No metrics' }
];

export const ALL_METRIC_CATEGORIES: KubeMetricCategory[] = [
  'cpu',
  'memory',
  'network',
  'filesystem'
];

export const DEFAULT_KUBE_METRICS_CONFIG: KubeMetricsConfig = {
  source: 'auto',
  provider: 'auto',
  useHttps: false,
  pathPrefix: '',
  refreshSeconds: 15,
  hiddenCategories: [],
  filterEmptyContainers: false
};

export interface PathPrefixValidationResult {
  ok: boolean;
  value: string;
  error?: string;
}

/**
 * Normalises and validates a Prometheus path prefix:
 * - Trims whitespace
 * - Drops trailing slashes
 * - '/' alone becomes '' (empty = no prefix)
 * - Then must match ^(/[A-Za-z0-9._~-]+)*$ and contain no '..'
 *
 * Returns { ok, value, error? }.
 */
export function validatePathPrefix(raw: string): PathPrefixValidationResult {
  let s = raw.trim();
  s = s.replace(/\/+$/, '');
  if (s.includes('..')) {
    return {
      ok: false,
      value: s,
      error: 'Starts with / and holds letters, digits and . _ ~ - only'
    };
  }
  const valid = /^(\/[A-Za-z0-9._~-]+)*$/.test(s);
  if (!valid) {
    return {
      ok: false,
      value: s,
      error: 'Starts with / and holds letters, digits and . _ ~ - only'
    };
  }
  return { ok: true, value: s };
}
