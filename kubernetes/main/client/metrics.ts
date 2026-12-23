import type { KubeMetrics, KubeMetricsRow } from '@ext/kubernetes/shared/types';
import { cpuMilli, memoryBytes } from '@ext/kubernetes/shared/kubeQuantity';
import { KubeApiError } from './errors';
import type { KubeHttp } from './http';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

type Obj = Record<string, unknown>;
const objects = (value: unknown): Obj[] => (Array.isArray(value) ? value.filter(isRecord) : []);

const DNS = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const BASE = '/apis/metrics.k8s.io/v1beta1';

const meta = (o: Obj): Obj => (isRecord(o.metadata) ? o.metadata : {});
const usageOf = (o: unknown): { cpuMilli: number; memoryBytes: number } => {
  const usage = isRecord(o) && isRecord(o.usage) ? o.usage : {};
  return { cpuMilli: cpuMilli(usage.cpu), memoryBytes: memoryBytes(usage.memory) };
};

/** Why metrics cannot be had, in words: a missing metrics-server is the usual cause and not an error. */
function unavailable(kind: KubeMetrics['kind'], err: unknown): KubeMetrics {
  const status = (err as KubeApiError).status;
  const reason =
    status === 404 || status === 503
      ? 'This cluster has no metrics-server, so there are no CPU or memory figures.'
      : status === 403
        ? 'This account may not read metrics.'
        : `Metrics could not be read: ${errorMessage(err)}`;
  return { kind, available: false, reason, readAt: Date.now(), rows: [] };
}

/** Pods or nodes in use right now. Never throws for a cluster that simply has no metrics. */
export async function readMetrics(
  http: KubeHttp,
  kind: KubeMetrics['kind'],
  namespace?: string
): Promise<KubeMetrics> {
  if (kind !== 'pods' && kind !== 'nodes') throw new KubeApiError('Metrics are for pods or nodes.');
  if (namespace && !DNS.test(namespace)) throw new KubeApiError('That is not a namespace.');
  try {
    const path =
      kind === 'pods' && namespace
        ? `${BASE}/namespaces/${encodeURIComponent(namespace)}/pods`
        : `${BASE}/${kind}`;
    const list = await http.json<{ items?: Obj[] }>({ path, query: { limit: 5000 } });
    let rows: KubeMetricsRow[];
    if (kind === 'nodes') {
      const allocatable = await nodeAllocatable(http);
      rows = (list.items ?? []).map(item => {
        const name = String(meta(item).name ?? '');
        return {
          name,
          ...usageOf(item),
          ...(allocatable.has(name) ? { allocatable: allocatable.get(name) } : {})
        };
      });
    } else {
      rows = (list.items ?? []).map(item => {
        const containers = objects(item.containers).map(c => ({
          name: String(c.name ?? ''),
          ...usageOf(c)
        }));
        return {
          namespace: String(meta(item).namespace ?? ''),
          name: String(meta(item).name ?? ''),
          cpuMilli: containers.reduce((sum, c) => sum + c.cpuMilli, 0),
          memoryBytes: containers.reduce((sum, c) => sum + c.memoryBytes, 0),
          containers
        };
      });
    }
    return { kind, available: true, readAt: Date.now(), rows };
  } catch (err) {
    if (err instanceof KubeApiError || (err as KubeApiError).status !== undefined) {
      return unavailable(kind, err);
    }
    throw err;
  }
}

/** What each node can give to pods; empty when the account may not list nodes. */
async function nodeAllocatable(
  http: KubeHttp
): Promise<Map<string, { cpuMilli: number; memoryBytes: number }>> {
  const out = new Map<string, { cpuMilli: number; memoryBytes: number }>();
  try {
    const nodes = await http.json<{ items?: Obj[] }>({
      path: '/api/v1/nodes',
      query: { limit: 5000 }
    });
    for (const node of nodes.items ?? []) {
      const status = isRecord(node.status) ? node.status : {};
      const allocatable = isRecord(status.allocatable) ? status.allocatable : {};
      out.set(String(meta(node).name ?? ''), {
        cpuMilli: cpuMilli(allocatable.cpu),
        memoryBytes: memoryBytes(allocatable.memory)
      });
    }
  } catch {
    // Without them, nodes show use but not a share.
  }
  return out;
}
