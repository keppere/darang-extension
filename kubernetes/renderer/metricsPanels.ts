import { parseQuantity } from '@ext/kubernetes/shared/kubeQuantity';

export type MetricsPanelKind = 'pod' | 'node' | 'workload' | 'namespace' | 'service' | 'ingress';

const WORKLOAD_KINDS = new Set([
  'Deployment',
  'ReplicaSet',
  'StatefulSet',
  'DaemonSet',
  'Job',
  'CronJob'
]);

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Determine which panel kind an object gets, or null if this kind has no metrics panel.
 */
export function panelKindFor(
  kindOrObject: string | Record<string, unknown> | null | undefined
): MetricsPanelKind | null {
  if (!kindOrObject) return null;
  const kind =
    typeof kindOrObject === 'string'
      ? kindOrObject
      : typeof kindOrObject.kind === 'string'
        ? kindOrObject.kind
        : undefined;
  if (!kind) return null;

  if (kind === 'Pod') return 'pod';
  if (kind === 'Node') return 'node';
  if (kind === 'Namespace') return 'namespace';
  if (kind === 'Service') return 'service';
  if (kind === 'Ingress') return 'ingress';
  if (WORKLOAD_KINDS.has(kind)) return 'workload';

  return null;
}

export function hasMetricsPanel(
  kindOrObject: string | Record<string, unknown> | null | undefined
): boolean {
  return panelKindFor(kindOrObject) !== null;
}

export interface PodResourceTotals {
  cpuRequest?: number; // cores
  cpuLimit?: number; // cores
  memoryRequest?: number; // MiB
  memoryLimit?: number; // MiB
}

/**
 * Sum CPU and memory requests and limits across spec.containers of a Pod.
 * Init containers and ephemeral containers are excluded.
 * If neither requests nor limits are set for a resource, that field remains undefined.
 */
export function podResourceTotals(
  pod: Record<string, unknown> | null | undefined
): PodResourceTotals {
  if (!isObj(pod) || !isObj(pod.spec) || !Array.isArray(pod.spec.containers)) {
    return {};
  }

  let totalCpuReq = 0;
  let totalCpuLim = 0;
  let totalMemReq = 0;
  let totalMemLim = 0;

  let hasCpuReq = false;
  let hasCpuLim = false;
  let hasMemReq = false;
  let hasMemLim = false;

  for (const c of pod.spec.containers) {
    if (!isObj(c)) continue;
    const resources = isObj(c.resources) ? c.resources : undefined;
    if (!resources) continue;

    const requests = isObj(resources.requests) ? resources.requests : undefined;
    if (requests) {
      if (requests.cpu !== undefined) {
        const val = parseQuantity(requests.cpu);
        if (Number.isFinite(val) && val >= 0) {
          totalCpuReq += val;
          hasCpuReq = true;
        }
      }
      if (requests.memory !== undefined) {
        const val = parseQuantity(requests.memory);
        if (Number.isFinite(val) && val >= 0) {
          totalMemReq += val / (1024 * 1024);
          hasMemReq = true;
        }
      }
    }

    const limits = isObj(resources.limits) ? resources.limits : undefined;
    if (limits) {
      if (limits.cpu !== undefined) {
        const val = parseQuantity(limits.cpu);
        if (Number.isFinite(val) && val >= 0) {
          totalCpuLim += val;
          hasCpuLim = true;
        }
      }
      if (limits.memory !== undefined) {
        const val = parseQuantity(limits.memory);
        if (Number.isFinite(val) && val >= 0) {
          totalMemLim += val / (1024 * 1024);
          hasMemLim = true;
        }
      }
    }
  }

  const result: PodResourceTotals = {};
  if (hasCpuReq) result.cpuRequest = Math.round(totalCpuReq * 1000) / 1000;
  if (hasCpuLim) result.cpuLimit = Math.round(totalCpuLim * 1000) / 1000;
  if (hasMemReq) result.memoryRequest = Math.round(totalMemReq * 100) / 100;
  if (hasMemLim) result.memoryLimit = Math.round(totalMemLim * 100) / 100;

  return result;
}

export interface NodeResourceTotals {
  cpuAllocatable?: number; // cores
  cpuCapacity?: number; // cores
  memoryAllocatable?: number; // MiB
  memoryCapacity?: number; // MiB
}

/**
 * Extract allocatable and capacity CPU and memory from a Node's status.
 */
export function nodeResourceTotals(
  node: Record<string, unknown> | null | undefined
): NodeResourceTotals {
  if (!isObj(node) || !isObj(node.status)) {
    return {};
  }

  const result: NodeResourceTotals = {};
  const status = node.status;

  if (isObj(status.allocatable)) {
    if (status.allocatable.cpu !== undefined) {
      const val = parseQuantity(status.allocatable.cpu);
      if (Number.isFinite(val) && val >= 0) {
        result.cpuAllocatable = Math.round(val * 1000) / 1000;
      }
    }
    if (status.allocatable.memory !== undefined) {
      const val = parseQuantity(status.allocatable.memory);
      if (Number.isFinite(val) && val >= 0) {
        result.memoryAllocatable = Math.round((val / (1024 * 1024)) * 100) / 100;
      }
    }
  }

  if (isObj(status.capacity)) {
    if (status.capacity.cpu !== undefined) {
      const val = parseQuantity(status.capacity.cpu);
      if (Number.isFinite(val) && val >= 0) {
        result.cpuCapacity = Math.round(val * 1000) / 1000;
      }
    }
    if (status.capacity.memory !== undefined) {
      const val = parseQuantity(status.capacity.memory);
      if (Number.isFinite(val) && val >= 0) {
        result.memoryCapacity = Math.round((val / (1024 * 1024)) * 100) / 100;
      }
    }
  }

  return result;
}

export interface PodCandidate {
  name: string;
  namespace?: string;
  labels?: Record<string, string>;
  spec?: Record<string, unknown>;
  [key: string]: unknown;
}

function extractPodInfo(item: unknown): {
  name: string;
  namespace?: string;
  labels: Record<string, string>;
  spec?: Record<string, unknown>;
  raw: Record<string, unknown>;
} | null {
  if (!isObj(item)) return null;

  if (isObj(item.metadata)) {
    const meta = item.metadata;
    const name = typeof meta.name === 'string' ? meta.name : '';
    const namespace = typeof meta.namespace === 'string' ? meta.namespace : undefined;
    const labels: Record<string, string> = {};
    if (isObj(meta.labels)) {
      for (const [k, v] of Object.entries(meta.labels)) {
        if (v !== undefined && v !== null) labels[k] = String(v);
      }
    }
    const spec = isObj(item.spec) ? item.spec : undefined;
    return { name, namespace, labels, spec, raw: item };
  }

  if (typeof item.name === 'string') {
    const name = item.name;
    const namespace = typeof item.namespace === 'string' ? item.namespace : undefined;
    const labels: Record<string, string> = {};
    if (isObj(item.labels)) {
      for (const [k, v] of Object.entries(item.labels)) {
        if (v !== undefined && v !== null) labels[k] = String(v);
      }
    }
    const spec = isObj(item.spec) ? item.spec : undefined;
    return { name, namespace, labels, spec, raw: item };
  }

  return null;
}

/**
 * Check whether a pod's labels match a Kubernetes selector.
 * Supports:
 * - workload selector: `{ matchLabels?: {...}, matchExpressions?: [...] }`
 * - Service selector: `{ [labelKey]: labelValue, ... }`
 */
export function matchesSelector(podLabels: Record<string, string>, selector: unknown): boolean {
  if (!isObj(selector)) return false;

  const hasMatchLabels = isObj(selector.matchLabels);
  const hasMatchExpressions = Array.isArray(selector.matchExpressions);

  if (hasMatchLabels || hasMatchExpressions) {
    if (hasMatchLabels) {
      const matchLabels = selector.matchLabels as Record<string, unknown>;
      for (const [key, value] of Object.entries(matchLabels)) {
        if (value === undefined) continue;
        if (podLabels[key] !== String(value)) {
          return false;
        }
      }
    }

    if (hasMatchExpressions) {
      const matchExpressions = selector.matchExpressions as unknown[];
      for (const expr of matchExpressions) {
        if (!isObj(expr) || typeof expr.key !== 'string') continue;
        const key = expr.key;
        const op = expr.operator;
        const values = Array.isArray(expr.values) ? expr.values.map(String) : [];

        switch (op) {
          case 'In':
            if (!(key in podLabels) || !values.includes(podLabels[key])) {
              return false;
            }
            break;
          case 'NotIn':
            if (key in podLabels && values.includes(podLabels[key])) {
              return false;
            }
            break;
          case 'Exists':
            if (!(key in podLabels)) {
              return false;
            }
            break;
          case 'DoesNotExist':
            if (key in podLabels) {
              return false;
            }
            break;
          default:
            return false;
        }
      }
    }

    return true;
  }

  // Plain selector map (e.g. Service spec.selector)
  const entries = Object.entries(selector);
  if (entries.length === 0) return false;

  for (const [key, value] of entries) {
    if (value === undefined) continue;
    if (podLabels[key] !== String(value)) {
      return false;
    }
  }

  return true;
}

/**
 * Service names referenced by an Ingress (defaultBackend + rules.http.paths.backend).
 */
export function ingressServiceNames(ingress: Record<string, unknown> | null | undefined): string[] {
  if (!isObj(ingress) || !isObj(ingress.spec)) return [];

  const serviceNames = new Set<string>();
  const spec = ingress.spec;

  // defaultBackend (v1: defaultBackend.service.name, v1beta1: defaultBackend.backend.serviceName)
  if (isObj(spec.defaultBackend)) {
    const db = spec.defaultBackend;
    if (isObj(db.service) && typeof db.service.name === 'string') {
      serviceNames.add(db.service.name);
    } else if (typeof db.serviceName === 'string') {
      serviceNames.add(db.serviceName);
    }
  }

  // rules
  if (Array.isArray(spec.rules)) {
    for (const rule of spec.rules) {
      if (!isObj(rule) || !isObj(rule.http) || !Array.isArray(rule.http.paths)) continue;
      for (const path of rule.http.paths) {
        if (!isObj(path) || !isObj(path.backend)) continue;
        const backend = path.backend;
        if (isObj(backend.service) && typeof backend.service.name === 'string') {
          serviceNames.add(backend.service.name);
        } else if (typeof backend.serviceName === 'string') {
          serviceNames.add(backend.serviceName);
        }
      }
    }
  }

  return Array.from(serviceNames);
}

/**
 * Find matching pods for an object according to design decisions:
 * - Pod: matches candidate pod of same name (and namespace)
 * - Node: matches candidate pods with spec.nodeName === nodeName
 * - Namespace: matches all pods in the namespace
 * - Service: matches pods in the namespace matching its selector
 * - Workload (Deployment, ReplicaSet, StatefulSet, DaemonSet, Job): matches pods in the namespace matching labelSelectorOf(object)
 * - CronJob: matches namespace's pods whose names start with object.name + '-'
 * - Ingress: pods matching any of the Services its rules name
 */
export function findPodsForObject<T extends Record<string, unknown> | PodCandidate>(
  object: Record<string, unknown> | null | undefined,
  candidatePods: readonly T[],
  services?: readonly Record<string, unknown>[]
): T[] {
  if (!isObj(object)) return [];
  const kind = typeof object.kind === 'string' ? object.kind : '';
  const meta = isObj(object.metadata) ? object.metadata : {};
  const name = typeof meta.name === 'string' ? meta.name : '';
  const namespace = typeof meta.namespace === 'string' ? meta.namespace : undefined;

  if (kind === 'Pod') {
    return candidatePods.filter(p => {
      const info = extractPodInfo(p);
      if (!info) return false;
      if (namespace && info.namespace && info.namespace !== namespace) return false;
      return info.name === name;
    });
  }

  if (kind === 'Node') {
    return candidatePods.filter(p => {
      const info = extractPodInfo(p);
      if (!info) return false;
      const podNode =
        info.spec && typeof info.spec.nodeName === 'string'
          ? info.spec.nodeName
          : (info.raw.nodeName as string | undefined);
      return podNode === name;
    });
  }

  if (kind === 'Namespace') {
    const targetNs = name;
    return candidatePods.filter(p => {
      const info = extractPodInfo(p);
      return info ? info.namespace === targetNs : false;
    });
  }

  if (kind === 'CronJob') {
    // Owner chain by ownerReferences is not available from the metrics rows, so use the namespace's pods whose names start with the object's name plus '-'.
    const prefix = `${name}-`;
    return candidatePods.filter(p => {
      const info = extractPodInfo(p);
      if (!info) return false;
      if (namespace && info.namespace && info.namespace !== namespace) return false;
      return info.name.startsWith(prefix);
    });
  }

  if (kind === 'Service') {
    const spec = isObj(object.spec) ? object.spec : undefined;
    const selector = spec && isObj(spec.selector) ? spec.selector : undefined;
    if (!selector) return [];

    return candidatePods.filter(p => {
      const info = extractPodInfo(p);
      if (!info) return false;
      if (namespace && info.namespace && info.namespace !== namespace) return false;
      return matchesSelector(info.labels, selector);
    });
  }

  if (WORKLOAD_KINDS.has(kind)) {
    const spec = isObj(object.spec) ? object.spec : undefined;
    const selector = spec && isObj(spec.selector) ? spec.selector : undefined;
    if (!selector) return [];

    return candidatePods.filter(p => {
      const info = extractPodInfo(p);
      if (!info) return false;
      if (namespace && info.namespace && info.namespace !== namespace) return false;
      return matchesSelector(info.labels, selector);
    });
  }

  if (kind === 'Ingress') {
    const svcNames = ingressServiceNames(object);
    if (svcNames.length === 0 || !services || services.length === 0) return [];

    const matchingServices = services.filter(s => {
      if (!isObj(s)) return false;
      const sMeta = isObj(s.metadata) ? s.metadata : {};
      const sName = typeof sMeta.name === 'string' ? sMeta.name : '';
      const sNs = typeof sMeta.namespace === 'string' ? sMeta.namespace : undefined;
      if (namespace && sNs && sNs !== namespace) return false;
      return svcNames.includes(sName);
    });

    const selectors = matchingServices
      .map(s => (isObj(s.spec) && isObj(s.spec.selector) ? s.spec.selector : null))
      .filter((sel): sel is Record<string, unknown> => sel !== null);

    if (selectors.length === 0) return [];

    return candidatePods.filter(p => {
      const info = extractPodInfo(p);
      if (!info) return false;
      if (namespace && info.namespace && info.namespace !== namespace) return false;
      return selectors.some(sel => matchesSelector(info.labels, sel));
    });
  }

  return [];
}

export function findPodNamesForObject(
  object: Record<string, unknown> | null | undefined,
  candidatePods: readonly (Record<string, unknown> | PodCandidate)[],
  services?: readonly Record<string, unknown>[]
): string[] {
  const pods = findPodsForObject(object, candidatePods, services);
  const names: string[] = [];
  for (const p of pods) {
    const info = extractPodInfo(p);
    if (info?.name) names.push(info.name);
  }
  return names;
}

export interface TimeRangeOption {
  label: string;
  ms: number;
}

export const TIME_RANGE_OPTIONS: readonly TimeRangeOption[] = [
  { label: '5 m', ms: 5 * 60 * 1000 },
  { label: '15 m', ms: 15 * 60 * 1000 },
  { label: '1 h', ms: 60 * 60 * 1000 },
  { label: '2 h', ms: 120 * 60 * 1000 }
];

export function isRangeDisabled(rangeMs: number, availableSpanMs: number): boolean {
  return rangeMs > availableSpanMs;
}

export function formatAvailableSpan(ms: number): string {
  if (ms <= 0) return '0s';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) {
    return remSec === 0 ? `${min}m` : `${min}m ${remSec}s`;
  }
  const hours = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin === 0 ? `${hours}h` : `${hours}h ${remMin}m`;
}

export function clampRange(rangeMs: number, availableSpanMs: number): number {
  if (rangeMs <= availableSpanMs) return rangeMs;
  const valid = TIME_RANGE_OPTIONS.filter(opt => opt.ms <= availableSpanMs);
  if (valid.length > 0) return valid[valid.length - 1].ms;
  return TIME_RANGE_OPTIONS[0].ms;
}
