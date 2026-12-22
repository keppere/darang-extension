import type { KubeMetricsRow, KubeObjectRef, KubeTableResult } from '@ext/kubernetes/shared/types';
import type { KubeLinkTarget } from './columns';
import {
  cpuMilli,
  memoryBytes,
  formatCpu,
  formatMemory
} from '@ext/kubernetes/shared/kubeQuantity';
import { metricKey } from './metrics';

export interface AttentionItem {
  ref: KubeObjectRef;
  /** `Pod`, `Node`, `Deployment`. */
  kind: string;
  reason: string;
  detail?: string;
  /** Worse things first. */
  severity: 'error' | 'warning';
}

export interface ClusterOverview {
  nodes?: {
    ready: number;
    total: number;
    capacityCpu?: number;
    capacityMemory?: number;
    capacityPods?: number;
    allocatableCpu?: number;
    allocatableMemory?: number;
    allocatablePods?: number;
    list?: Array<Record<string, unknown>>;
    links?: Array<Record<string, KubeLinkTarget | undefined> | undefined>;
    allNodeNames?: string[];
  };
  pods?: {
    running: number;
    total: number;
    notReady: number;
    pending?: number;
    succeeded?: number;
    failed?: number;
    unknown?: number;
    scheduled?: number;
    requestsCpu?: number;
    requestsMemory?: number;
    limitsCpu?: number;
    limitsMemory?: number;
    hasMore?: boolean;
  };
  deployments?: { available: number; total: number };
  statefulsets?: { ready: number; total: number };
  daemonsets?: { ready: number; total: number };
  jobs?: { failed: number; total: number };
  persistentvolumeclaims?: { bound: number; total: number };
  namespaces?: number;
  /** Warning events in the list, which is the latest page of them. */
  warnings?: number;
  warningsFeed?: Array<{
    row: Record<string, unknown>;
    link?: KubeLinkTarget;
  }>;
  topConsumers?: {
    podsByCpu: Array<{ row: Record<string, unknown>; links: Record<string, KubeLinkTarget> }>;
    podsByMemory: Array<{ row: Record<string, unknown>; links: Record<string, KubeLinkTarget> }>;
    namespacesByCpu: Array<{ row: Record<string, unknown>; links: Record<string, KubeLinkTarget> }>;
  };
  attention: AttentionItem[];
}

export interface OverviewTables {
  nodes?: KubeTableResult;
  pods?: KubeTableResult;
  deployments?: KubeTableResult;
  statefulsets?: KubeTableResult;
  daemonsets?: KubeTableResult;
  jobs?: KubeTableResult;
  persistentvolumeclaims?: KubeTableResult;
  namespaces?: KubeTableResult;
  events?: KubeTableResult;
}

export type NodeFilter = 'all' | 'control-plane' | 'worker' | string;

export interface ClusterOverviewOptions {
  nodeFilter?: NodeFilter;
  nodeMetrics?: ReadonlyMap<string, KubeMetricsRow>;
  podMetrics?: ReadonlyMap<string, KubeMetricsRow>;
}

/** The cell a named column holds in a row, or undefined when the server did not print that column. */
function cell(table: KubeTableResult, row: number, column: string): string | undefined {
  const at = table.columns.findIndex(c => c.name.toLowerCase() === column.toLowerCase());
  const value = at >= 0 ? table.rows[row]?.[at] : undefined;
  return value === null || value === undefined ? undefined : String(value);
}

/** `2/3` as ready and wanted. */
export function fraction(text: string | undefined): [number, number] | undefined {
  const m = /^(\d+)\/(\d+)$/.exec(text ?? '');
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

export function isControlPlaneNode(labels?: Record<string, unknown> | null): boolean {
  if (!labels) return false;
  return (
    'node-role.kubernetes.io/control-plane' in labels ||
    'node-role.kubernetes.io/master' in labels ||
    labels['kubernetes.io/role'] === 'master' ||
    labels['kubernetes.io/role'] === 'control-plane'
  );
}

export function getNodeRoles(labels?: Record<string, unknown> | null): string {
  if (!labels || typeof labels !== 'object') return '';
  const roles = Object.keys(labels)
    .filter(k => k.startsWith('node-role.kubernetes.io/'))
    .map(k => k.replace('node-role.kubernetes.io/', ''));
  if (roles.length > 0) return roles.join(', ');
  return isControlPlaneNode(labels) ? 'control-plane' : 'worker';
}

const FINISHED = new Set(['Completed', 'Succeeded']);
const MAX_ATTENTION = 25;

/**
 * What the lists say about the cluster's health, for the overview. Each list is optional: an account that may
 * not list nodes still gets the rest.
 */
export function summarizeCluster(
  tables: OverviewTables,
  options?: ClusterOverviewOptions
): ClusterOverview {
  const attention: AttentionItem[] = [];
  const out: ClusterOverview = { attention };
  const nodeFilter = options?.nodeFilter ?? 'all';

  let filteredNodeNamesSet: Set<string> | undefined;

  if (tables.nodes) {
    let ready = 0;
    const allNodeNames: string[] = [];
    const filteredNodes: Array<{
      name: string;
      obj?: Record<string, unknown>;
      rowIdx: number;
    }> = [];

    tables.nodes.rows.forEach((_, row) => {
      const obj = tables.nodes!.objects?.[row] as Record<string, unknown> | undefined;
      const ref = tables.nodes!.refs[row];
      const name =
        (obj?.metadata as { name?: string } | undefined)?.name ??
        ref?.name ??
        cell(tables.nodes!, row, 'Name') ??
        `node-${row}`;
      allNodeNames.push(name);

      const status = cell(tables.nodes!, row, 'Status') ?? '';
      if (/^Ready\b/.test(status) && !status.includes('NotReady')) ready += 1;
      if (!/^Ready$/.test(status)) {
        attention.push({
          ref: tables.nodes!.refs[row],
          kind: 'Node',
          reason: status || 'Unknown',
          severity: /^Ready/.test(status) ? 'warning' : 'error'
        });
      }

      const labels = (obj?.metadata as { labels?: Record<string, unknown> } | undefined)?.labels;
      const isCp = isControlPlaneNode(labels);
      let matchesFilter = true;
      if (nodeFilter === 'control-plane') matchesFilter = isCp;
      else if (nodeFilter === 'worker') matchesFilter = !isCp;
      else if (nodeFilter && nodeFilter !== 'all') matchesFilter = name === nodeFilter;

      if (matchesFilter) {
        filteredNodes.push({ name, obj, rowIdx: row });
      }
    });

    out.nodes = { ready, total: tables.nodes.rows.length };

    if (tables.nodes.objects) {
      filteredNodeNamesSet = new Set(filteredNodes.map(n => n.name));
      let capacityCpu = 0;
      let capacityMemory = 0;
      let capacityPods = 0;
      let allocatableCpu = 0;
      let allocatableMemory = 0;
      let allocatablePods = 0;

      const gridRows: Array<Record<string, unknown>> = [];
      const gridLinks: Array<Record<string, KubeLinkTarget | undefined> | undefined> = [];

      filteredNodes.forEach(({ name, obj, rowIdx }) => {
        const statusObj = obj?.status as
          | {
              capacity?: Record<string, unknown>;
              allocatable?: Record<string, unknown>;
              nodeInfo?: { kubeletVersion?: string };
            }
          | undefined;
        const cap = statusObj?.capacity;
        const alloc = statusObj?.allocatable;

        const cCpu = cpuMilli(cap?.cpu);
        const cMem = memoryBytes(cap?.memory);
        const cPods = Number(cap?.pods) || 0;

        const aCpu = cpuMilli(alloc?.cpu);
        const aMem = memoryBytes(alloc?.memory);
        const aPods = Number(alloc?.pods) || 0;

        if (Number.isFinite(cCpu)) capacityCpu += cCpu;
        if (Number.isFinite(cMem)) capacityMemory += cMem;
        if (Number.isFinite(cPods)) capacityPods += cPods;

        if (Number.isFinite(aCpu)) allocatableCpu += aCpu;
        if (Number.isFinite(aMem)) allocatableMemory += aMem;
        if (Number.isFinite(aPods)) allocatablePods += aPods;

        let podsOnNode = 0;
        if (tables.pods) {
          tables.pods.rows.forEach((_, pIdx) => {
            const pObj = tables.pods!.objects?.[pIdx] as Record<string, unknown> | undefined;
            const assigned =
              (pObj?.spec as { nodeName?: string } | undefined)?.nodeName ??
              cell(tables.pods!, pIdx, 'Node');
            if (assigned === name) podsOnNode++;
          });
        }

        const m = options?.nodeMetrics?.get(name);
        const cpuPct = m && aCpu > 0 ? `${Math.round((m.cpuMilli / aCpu) * 100)}%` : '—';
        const memPct = m && aMem > 0 ? `${Math.round((m.memoryBytes / aMem) * 100)}%` : '—';

        const nodeStatus = cell(tables.nodes!, rowIdx, 'Status') || 'Ready';
        const labels = (obj?.metadata as { labels?: Record<string, unknown> } | undefined)?.labels;
        const roles = getNodeRoles(labels);
        const version =
          statusObj?.nodeInfo?.kubeletVersion ?? cell(tables.nodes!, rowIdx, 'Version') ?? '—';
        const age =
          (obj?.metadata as { creationTimestamp?: string } | undefined)?.creationTimestamp ??
          cell(tables.nodes!, rowIdx, 'Age') ??
          '';

        gridRows.push({
          Name: name,
          Status: nodeStatus,
          Roles: roles,
          'CPU %': cpuPct,
          'Memory %': memPct,
          Pods: `${podsOnNode}/${aPods}`,
          Version: version,
          Age: age
        });

        gridLinks.push({
          Name: { kind: 'Node', name }
        });
      });

      out.nodes.capacityCpu = capacityCpu;
      out.nodes.capacityMemory = capacityMemory;
      out.nodes.capacityPods = capacityPods;
      out.nodes.allocatableCpu = allocatableCpu;
      out.nodes.allocatableMemory = allocatableMemory;
      out.nodes.allocatablePods = allocatablePods;
      out.nodes.list = gridRows;
      out.nodes.links = gridLinks;
      out.nodes.allNodeNames = allNodeNames;
    }
  }

  if (tables.pods) {
    let running = 0;
    let notReady = 0;
    let pending = 0;
    let succeeded = 0;
    let failed = 0;
    let unknown = 0;
    let scheduled = 0;

    let requestsCpu = 0;
    let requestsMemory = 0;
    let limitsCpu = 0;
    let limitsMemory = 0;

    tables.pods.rows.forEach((_, row) => {
      const obj = tables.pods!.objects?.[row] as Record<string, unknown> | undefined;
      const ref = tables.pods!.refs[row];
      const status =
        cell(tables.pods!, row, 'Status') ??
        (obj?.status as { phase?: string } | undefined)?.phase ??
        '';
      const readyFraction = fraction(cell(tables.pods!, row, 'Ready'));

      const nodeName =
        (obj?.spec as { nodeName?: string } | undefined)?.nodeName ??
        cell(tables.pods!, row, 'Node');
      const isFilteredNode =
        !filteredNodeNamesSet || (nodeName ? filteredNodeNamesSet.has(nodeName) : false);

      if (status === 'Running') running += 1;
      if (!FINISHED.has(status)) {
        const unready = !!readyFraction && readyFraction[0] < readyFraction[1];
        if (status !== 'Running') {
          notReady += 1;
          attention.push({
            ref,
            kind: 'Pod',
            reason: status || 'Unknown',
            detail: `Restarts: ${cell(tables.pods!, row, 'Restarts') ?? '0'}`,
            severity: /Crash|Error|Failed|ImagePull|Evicted|OOM/.test(status) ? 'error' : 'warning'
          });
        } else if (unready) {
          notReady += 1;
          attention.push({
            ref,
            kind: 'Pod',
            reason: `Not ready ${readyFraction[0]}/${readyFraction[1]}`,
            severity: 'warning'
          });
        }
      }

      if (isFilteredNode) {
        if (nodeName) scheduled += 1;

        const phase = (
          (obj?.status as { phase?: string } | undefined)?.phase ?? status
        ).toLowerCase();
        if (phase === 'running') {
          // counted above
        } else if (phase === 'pending') pending += 1;
        else if (phase === 'succeeded' || phase === 'completed') succeeded += 1;
        else if (phase === 'failed') failed += 1;
        else unknown += 1;

        if (status === 'Running' || status === 'Pending') {
          const specContainers =
            (
              obj?.spec as
                | {
                    containers?: Array<{
                      resources?: {
                        requests?: Record<string, unknown>;
                        limits?: Record<string, unknown>;
                      };
                    }>;
                  }
                | undefined
            )?.containers ?? [];
          for (const c of specContainers) {
            const req = c.resources?.requests;
            const lim = c.resources?.limits;
            if (req?.cpu) {
              const val = cpuMilli(req.cpu);
              if (Number.isFinite(val)) requestsCpu += val;
            }
            if (req?.memory) {
              const val = memoryBytes(req.memory);
              if (Number.isFinite(val)) requestsMemory += val;
            }
            if (lim?.cpu) {
              const val = cpuMilli(lim.cpu);
              if (Number.isFinite(val)) limitsCpu += val;
            }
            if (lim?.memory) {
              const val = memoryBytes(lim.memory);
              if (Number.isFinite(val)) limitsMemory += val;
            }
          }
        }
      }
    });

    out.pods = { running, total: tables.pods.rows.length, notReady };

    if (tables.pods.objects) {
      out.pods.pending = pending;
      out.pods.succeeded = succeeded;
      out.pods.failed = failed;
      out.pods.unknown = unknown;
      out.pods.scheduled = scheduled;
      out.pods.requestsCpu = requestsCpu;
      out.pods.requestsMemory = requestsMemory;
      out.pods.limitsCpu = limitsCpu;
      out.pods.limitsMemory = limitsMemory;
      out.pods.hasMore = (tables.pods.remaining ?? 0) > 0 || !!tables.pods.continue;
    }
  }

  if (tables.deployments) {
    let available = 0;
    tables.deployments.rows.forEach((_, row) => {
      const ready = fraction(cell(tables.deployments!, row, 'Ready'));
      if (ready && ready[0] >= ready[1]) available += 1;
      else if (ready) {
        attention.push({
          ref: tables.deployments!.refs[row],
          kind: 'Deployment',
          reason: `${ready[0]}/${ready[1]} ready`,
          severity: ready[0] === 0 ? 'error' : 'warning'
        });
      }
    });
    out.deployments = { available, total: tables.deployments.rows.length };
  }

  if (tables.statefulsets) {
    let ready = 0;
    tables.statefulsets.rows.forEach((_, row) => {
      const obj = tables.statefulsets!.objects?.[row] as Record<string, unknown> | undefined;
      const statusObj = obj?.status as { readyReplicas?: number; replicas?: number } | undefined;
      const readyVal =
        statusObj?.readyReplicas ?? fraction(cell(tables.statefulsets!, row, 'Ready'))?.[0] ?? 0;
      const totalVal =
        statusObj?.replicas ??
        (obj?.spec as { replicas?: number } | undefined)?.replicas ??
        fraction(cell(tables.statefulsets!, row, 'Ready'))?.[1] ??
        1;
      if (readyVal >= totalVal && totalVal > 0) ready += 1;
    });
    out.statefulsets = { ready, total: tables.statefulsets.rows.length };
  }

  if (tables.daemonsets) {
    let ready = 0;
    tables.daemonsets.rows.forEach((_, row) => {
      const obj = tables.daemonsets!.objects?.[row] as Record<string, unknown> | undefined;
      const statusObj = obj?.status as
        { numberReady?: number; desiredNumberScheduled?: number } | undefined;
      const readyVal =
        statusObj?.numberReady ?? Number(cell(tables.daemonsets!, row, 'Ready')) ?? 0;
      const desiredVal =
        statusObj?.desiredNumberScheduled ?? Number(cell(tables.daemonsets!, row, 'Desired')) ?? 1;
      if (readyVal >= desiredVal && desiredVal > 0) ready += 1;
    });
    out.daemonsets = { ready, total: tables.daemonsets.rows.length };
  }

  if (tables.jobs) {
    let failed = 0;
    tables.jobs.rows.forEach((_, row) => {
      const obj = tables.jobs!.objects?.[row] as Record<string, unknown> | undefined;
      const statusObj = obj?.status as
        { failed?: number; conditions?: Array<{ type: string; status: string }> } | undefined;
      if ((statusObj?.failed ?? 0) > 0) failed += 1;
      else if (statusObj?.conditions?.some(c => c.type === 'Failed' && c.status === 'True')) {
        failed += 1;
      }
    });
    out.jobs = { failed, total: tables.jobs.rows.length };
  }

  if (tables.persistentvolumeclaims) {
    let bound = 0;
    tables.persistentvolumeclaims.rows.forEach((_, row) => {
      const obj = tables.persistentvolumeclaims!.objects?.[row] as
        Record<string, unknown> | undefined;
      const status =
        (obj?.status as { phase?: string } | undefined)?.phase ??
        cell(tables.persistentvolumeclaims!, row, 'Status') ??
        '';
      if (status === 'Bound') bound += 1;
    });
    out.persistentvolumeclaims = { bound, total: tables.persistentvolumeclaims.rows.length };
  }

  if (tables.namespaces) out.namespaces = tables.namespaces.rows.length;

  if (tables.events) {
    out.warnings = tables.events.rows.filter(
      (_, row) => cell(tables.events!, row, 'Type') === 'Warning'
    ).length;

    const warningsFeed: Array<{ row: Record<string, unknown>; link?: KubeLinkTarget }> = [];
    tables.events.rows.forEach((_, row) => {
      const type = cell(tables.events!, row, 'Type');
      if (type !== 'Warning') return;
      const obj = tables.events!.objects?.[row] as Record<string, unknown> | undefined;
      const ref = tables.events!.refs[row];
      const inv = (
        obj as { involvedObject?: { kind?: string; name?: string; namespace?: string } } | undefined
      )?.involvedObject;

      const targetName = inv?.name ?? cell(tables.events!, row, 'Object') ?? ref.name;
      const targetKind = inv?.kind ?? 'Pod';
      const targetNs = inv?.namespace ?? ref.namespace;
      const reason =
        (obj as { reason?: string } | undefined)?.reason ??
        cell(tables.events!, row, 'Reason') ??
        'Warning';
      const message =
        (obj as { message?: string } | undefined)?.message ??
        cell(tables.events!, row, 'Message') ??
        '';
      const count = Number(
        (obj as { count?: number } | undefined)?.count ?? cell(tables.events!, row, 'Count') ?? 1
      );
      const age =
        (
          obj as
            | {
                lastTimestamp?: string;
                eventTime?: string;
                metadata?: { creationTimestamp?: string };
              }
            | undefined
        )?.lastTimestamp ??
        (obj as { eventTime?: string } | undefined)?.eventTime ??
        (obj?.metadata as { creationTimestamp?: string } | undefined)?.creationTimestamp ??
        cell(tables.events!, row, 'Age') ??
        '';

      warningsFeed.push({
        row: {
          Object: targetName,
          Reason: reason,
          Message: message,
          Count: count,
          Age: age
        },
        link: {
          kind: targetKind,
          name: targetName,
          ...(targetNs ? { namespace: targetNs } : {})
        }
      });
    });
    out.warningsFeed = warningsFeed;
  }

  // Top consumers from pod metrics
  if (tables.pods && options?.podMetrics) {
    const scoredPods: Array<{
      name: string;
      namespace: string;
      cpuMilli: number;
      memoryBytes: number;
    }> = [];

    const nsCpuMap = new Map<string, { cpuMilli: number; podCount: number }>();

    tables.pods.rows.forEach((_, row) => {
      const obj = tables.pods!.objects?.[row] as Record<string, unknown> | undefined;
      const ref = tables.pods!.refs[row];
      const name = (obj?.metadata as { name?: string } | undefined)?.name ?? ref.name;
      const namespace =
        (obj?.metadata as { namespace?: string } | undefined)?.namespace ??
        ref.namespace ??
        'default';

      const key = metricKey({ namespace, name });
      const m = options.podMetrics!.get(key) ?? options.podMetrics!.get(name);
      if (m) {
        scoredPods.push({
          name,
          namespace,
          cpuMilli: m.cpuMilli,
          memoryBytes: m.memoryBytes
        });

        const cur = nsCpuMap.get(namespace) ?? { cpuMilli: 0, podCount: 0 };
        cur.cpuMilli += m.cpuMilli;
        cur.podCount += 1;
        nsCpuMap.set(namespace, cur);
      }
    });

    const topCpu = [...scoredPods].sort((a, b) => b.cpuMilli - a.cpuMilli).slice(0, 5);
    const podsByCpu = topCpu.map(p => ({
      row: {
        Name: p.name,
        Namespace: p.namespace,
        CPU: formatCpu(p.cpuMilli),
        Memory: formatMemory(p.memoryBytes)
      },
      links: {
        Name: { kind: 'Pod', name: p.name, namespace: p.namespace },
        Namespace: { kind: 'Namespace', name: p.namespace }
      }
    }));

    const topMem = [...scoredPods].sort((a, b) => b.memoryBytes - a.memoryBytes).slice(0, 5);
    const podsByMemory = topMem.map(p => ({
      row: {
        Name: p.name,
        Namespace: p.namespace,
        CPU: formatCpu(p.cpuMilli),
        Memory: formatMemory(p.memoryBytes)
      },
      links: {
        Name: { kind: 'Pod', name: p.name, namespace: p.namespace },
        Namespace: { kind: 'Namespace', name: p.namespace }
      }
    }));

    const topNs = Array.from(nsCpuMap.entries())
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.cpuMilli - a.cpuMilli)
      .slice(0, 5);

    const namespacesByCpu = topNs.map(ns => ({
      row: {
        Namespace: ns.name,
        CPU: formatCpu(ns.cpuMilli),
        Pods: ns.podCount
      },
      links: {
        Namespace: { kind: 'Namespace', name: ns.name }
      }
    }));

    out.topConsumers = { podsByCpu, podsByMemory, namespacesByCpu };
  }

  attention.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  attention.length = Math.min(attention.length, MAX_ATTENTION);
  return out;
}
