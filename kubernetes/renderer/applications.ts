import type { GridTone } from '@host/renderer/grid';
import { kubeStatusTone } from './statusTone';
import { labelSelectorOf } from '@ext/kubernetes/shared/kubeSelector';

export type ApplicationStatus = 'Running' | 'Pending' | 'Degraded' | 'Stopped';

export interface WorkloadSummary {
  kind: 'Deployment' | 'StatefulSet' | 'DaemonSet';
  name: string;
  namespace: string;
  ready: number;
  wanted: number;
  status: string;
  creationTimestamp: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  raw: Record<string, unknown>;
}

export interface ApplicationGroup {
  key: string;
  instance: string;
  application: string;
  namespace: string;
  managedBy: string;
  version: string;
  workloads: string;
  ready: string;
  readyCount: number;
  wantedCount: number;
  age: string;
  status: ApplicationStatus;
  labelSelector?: string;
  labels: Record<string, string>;
  items: WorkloadSummary[];
}

/**
 * Extracts a workload summary if the item belongs to an application.
 * A workload belongs to an application when it has one of:
 * - `app.kubernetes.io/name`
 * - `app.kubernetes.io/instance`
 * - `app.kubernetes.io/part-of`
 * - `app.kubernetes.io/managed-by`
 * - `meta.helm.sh/release-name` annotation
 */
export function extractWorkloadSummary(
  item: Record<string, unknown>,
  defaultKind?: 'Deployment' | 'StatefulSet' | 'DaemonSet'
): WorkloadSummary | null {
  const metadata = (item.metadata as Record<string, unknown> | undefined) || {};
  const name = typeof metadata.name === 'string' ? metadata.name : '';
  const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
  const rawLabels = (metadata.labels as Record<string, unknown> | undefined) || {};
  const rawAnnotations = (metadata.annotations as Record<string, unknown> | undefined) || {};

  const labels: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawLabels)) {
    if (typeof v === 'string') labels[k] = v;
  }
  const annotations: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawAnnotations)) {
    if (typeof v === 'string') annotations[k] = v;
  }

  const hasAppLabel =
    !!labels['app.kubernetes.io/name'] ||
    !!labels['app.kubernetes.io/instance'] ||
    !!labels['app.kubernetes.io/part-of'] ||
    !!labels['app.kubernetes.io/managed-by'] ||
    !!annotations['meta.helm.sh/release-name'];

  if (!hasAppLabel) {
    return null;
  }

  const kindStr = typeof item.kind === 'string' ? item.kind : defaultKind;
  let kind: 'Deployment' | 'StatefulSet' | 'DaemonSet';
  if (kindStr === 'Deployment' || kindStr === 'StatefulSet' || kindStr === 'DaemonSet') {
    kind = kindStr;
  } else if (defaultKind) {
    kind = defaultKind;
  } else {
    // If kind cannot be recognized, treat as Deployment default
    kind = 'Deployment';
  }

  const spec = (item.spec as Record<string, unknown> | undefined) || {};
  const status = (item.status as Record<string, unknown> | undefined) || {};

  let ready = 0;
  let wanted = 0;

  if (kind === 'Deployment') {
    wanted =
      typeof spec.replicas === 'number'
        ? spec.replicas
        : typeof status.replicas === 'number'
          ? status.replicas
          : 1;
    ready = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
  } else if (kind === 'StatefulSet') {
    wanted =
      typeof spec.replicas === 'number'
        ? spec.replicas
        : typeof status.replicas === 'number'
          ? status.replicas
          : 1;
    ready = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
  } else if (kind === 'DaemonSet') {
    wanted = typeof status.desiredNumberScheduled === 'number' ? status.desiredNumberScheduled : 0;
    ready = typeof status.numberReady === 'number' ? status.numberReady : 0;
  }

  const statusText = wanted > 0 && ready === wanted ? 'Running' : 'Pending';
  const creationTimestamp =
    typeof metadata.creationTimestamp === 'string' ? metadata.creationTimestamp : '';

  return {
    kind,
    name,
    namespace,
    ready,
    wanted,
    status: statusText,
    creationTimestamp,
    labels,
    annotations,
    raw: item
  };
}

/**
 * Semver-ish comparator for Kubernetes versions (e.g. "1.2.3", "v1.10.0-rc1", "2.0").
 * Returns positive if a > b, negative if a < b, 0 if equal.
 */
export function compareVersions(a: string, b: string): number {
  const normA = a.replace(/^[vV]/, '').trim();
  const normB = b.replace(/^[vV]/, '').trim();
  if (normA === normB) return 0;

  const partsA = normA.split(/[-.+]/);
  const partsB = normB.split(/[-.+]/);
  const maxLen = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < maxLen; i++) {
    const segA = partsA[i];
    const segB = partsB[i];

    if (segA === undefined) return -1;
    if (segB === undefined) return 1;

    const numA = Number(segA);
    const numB = Number(segB);
    const isNumA = !Number.isNaN(numA) && /^\d+$/.test(segA);
    const isNumB = !Number.isNaN(numB) && /^\d+$/.test(segB);

    if (isNumA && isNumB) {
      if (numA !== numB) return numA - numB;
    } else {
      const cmp = segA.localeCompare(segB);
      if (cmp !== 0) return cmp;
    }
  }

  return 0;
}

/**
 * Pick the newest version by semver-ish compare, or the first when identical.
 */
export function pickNewestVersion(versions: string[]): string {
  const nonEmpties = versions.map(v => v.trim()).filter(Boolean);
  if (nonEmpties.length === 0) return '—';

  let newest = nonEmpties[0];
  for (let i = 1; i < nonEmpties.length; i++) {
    if (compareVersions(nonEmpties[i], newest) > 0) {
      newest = nonEmpties[i];
    }
  }
  return newest;
}

/*
 * Status determination rules:
 * | Status   | Condition                                                                                      |
 * |----------|------------------------------------------------------------------------------------------------|
 * | Stopped  | Every workload has wanted === 0 (all scaled to 0)                                              |
 * | Degraded | At least one workload with wanted > 0 and ready === 0                                          |
 * | Pending  | Not all replicas ready (totalReady < totalWanted), and no workload with wanted > 0 and ready=0 |
 * | Running  | Every workload fully ready (ready === wanted for all, and totalWanted > 0)                     |
 */
export function computeApplicationStatus(items: WorkloadSummary[]): ApplicationStatus {
  if (items.length === 0) return 'Stopped';

  const allStopped = items.every(w => w.wanted === 0);
  if (allStopped) return 'Stopped';

  const hasDegraded = items.some(w => w.wanted > 0 && w.ready === 0);
  if (hasDegraded) return 'Degraded';

  const allFullyReady = items.every(w => w.ready >= w.wanted);
  if (allFullyReady) return 'Running';

  return 'Pending';
}

/**
 * Format the workload counts summary string, e.g. "2 Deployments, 1 StatefulSet".
 */
export function formatWorkloadCounts(items: WorkloadSummary[]): string {
  let deps = 0;
  let sts = 0;
  let ds = 0;

  for (const item of items) {
    if (item.kind === 'Deployment') deps++;
    else if (item.kind === 'StatefulSet') sts++;
    else if (item.kind === 'DaemonSet') ds++;
  }

  const parts: string[] = [];
  if (deps > 0) parts.push(`${deps} ${deps === 1 ? 'Deployment' : 'Deployments'}`);
  if (sts > 0) parts.push(`${sts} ${sts === 1 ? 'StatefulSet' : 'StatefulSets'}`);
  if (ds > 0) parts.push(`${ds} ${ds === 1 ? 'DaemonSet' : 'DaemonSets'}`);

  return parts.join(', ');
}

/**
 * Determines the label selector that formed the application group.
 * Priority:
 * 1. `app.kubernetes.io/instance=<value>`
 * 2. `app.kubernetes.io/part-of=<value>`
 * 3. `app.kubernetes.io/name=<value>`
 * 4. For a workload grouped by its own name because it has only `managed-by`/the Helm annotation:
 *    that workload's own selector (`labelSelectorOf`).
 */
export function determineGroupSelector(items: WorkloadSummary[]): string | undefined {
  for (const item of items) {
    if (item.labels['app.kubernetes.io/instance']) {
      return `app.kubernetes.io/instance=${item.labels['app.kubernetes.io/instance']}`;
    }
  }
  for (const item of items) {
    if (item.labels['app.kubernetes.io/part-of']) {
      return `app.kubernetes.io/part-of=${item.labels['app.kubernetes.io/part-of']}`;
    }
  }
  for (const item of items) {
    if (item.labels['app.kubernetes.io/name']) {
      return `app.kubernetes.io/name=${item.labels['app.kubernetes.io/name']}`;
    }
  }

  for (const item of items) {
    const sel = labelSelectorOf(item.raw);
    if (sel) return sel;
  }

  return undefined;
}

/**
 * Pure function grouping workloads (Deployments, StatefulSets, DaemonSets) into applications.
 *
 * Group key: namespace + (instance || part-of || name || workload name).
 */
export function groupApplications(
  items: Array<Record<string, unknown>>,
  defaultKind?: 'Deployment' | 'StatefulSet' | 'DaemonSet'
): ApplicationGroup[] {
  const summaries: WorkloadSummary[] = [];

  for (const item of items) {
    const summary = extractWorkloadSummary(item, defaultKind);
    if (summary) {
      summaries.push(summary);
    }
  }

  const groupsMap = new Map<string, WorkloadSummary[]>();

  for (const summary of summaries) {
    const instance =
      summary.labels['app.kubernetes.io/instance'] ||
      summary.labels['app.kubernetes.io/part-of'] ||
      summary.labels['app.kubernetes.io/name'] ||
      summary.name;

    const groupKey = `${summary.namespace}/${instance}`;
    const list = groupsMap.get(groupKey);
    if (list) {
      list.push(summary);
    } else {
      groupsMap.set(groupKey, [summary]);
    }
  }

  const result: ApplicationGroup[] = [];

  for (const [groupKey, groupItems] of groupsMap.entries()) {
    const first = groupItems[0];
    const namespace = first.namespace;

    const instance =
      first.labels['app.kubernetes.io/instance'] ||
      first.labels['app.kubernetes.io/part-of'] ||
      first.labels['app.kubernetes.io/name'] ||
      first.name;

    // Application: `name` || `part-of` || instance
    const appName =
      first.labels['app.kubernetes.io/name'] ||
      first.labels['app.kubernetes.io/part-of'] ||
      instance;

    // Managed By: label, or Helm from annotation, else —
    let managedBy = '—';
    for (const w of groupItems) {
      if (w.labels['app.kubernetes.io/managed-by']) {
        managedBy = w.labels['app.kubernetes.io/managed-by'];
        break;
      }
      if (w.annotations['meta.helm.sh/release-name']) {
        managedBy = 'Helm';
        break;
      }
    }

    // Version: app.kubernetes.io/version; when differ, newest by semver compare
    const versions = groupItems
      .map(w => w.labels['app.kubernetes.io/version'])
      .filter((v): v is string => typeof v === 'string');
    const version = pickNewestVersion(versions);

    // Workloads count
    const workloads = formatWorkloadCounts(groupItems);

    // Ready sum
    let totalReady = 0;
    let totalWanted = 0;
    let oldestTimestamp = '';
    let oldestMs = Infinity;

    for (const w of groupItems) {
      totalReady += w.ready;
      totalWanted += w.wanted;
      if (w.creationTimestamp) {
        const ms = new Date(w.creationTimestamp).getTime();
        if (!Number.isNaN(ms) && ms < oldestMs) {
          oldestMs = ms;
          oldestTimestamp = w.creationTimestamp;
        }
      }
    }

    const ready = `${totalReady}/${totalWanted}`;
    const status = computeApplicationStatus(groupItems);
    const labelSelector = determineGroupSelector(groupItems);

    // Collect all relevant labels across workloads
    const allLabels: Record<string, string> = {};
    for (const w of groupItems) {
      for (const [k, v] of Object.entries(w.labels)) {
        if (k.startsWith('app.kubernetes.io/') || k === 'app' || k === 'release') {
          allLabels[k] = v;
        }
      }
      if (w.annotations['meta.helm.sh/release-name']) {
        allLabels['meta.helm.sh/release-name'] = w.annotations['meta.helm.sh/release-name'];
      }
    }

    result.push({
      key: groupKey,
      instance,
      application: appName,
      namespace,
      managedBy,
      version,
      workloads,
      ready,
      readyCount: totalReady,
      wantedCount: totalWanted,
      age: oldestTimestamp,
      status,
      labelSelector,
      labels: allLabels,
      items: groupItems
    });
  }

  // Sort by namespace then instance
  return result.sort((a, b) =>
    a.namespace !== b.namespace
      ? a.namespace.localeCompare(b.namespace)
      : a.instance.localeCompare(b.instance)
  );
}

/**
 * Status tone resolver for applications grid:
 * - Ready column: parses "ready/wanted" ratio into success/warning/error/neutral.
 * - Other columns: delegates to kubeStatusTone.
 */
export function applicationStatusTone(value: string, colName?: string): GridTone {
  if (colName === 'Ready') {
    const match = /^(\d+)\/(\d+)$/.exec(value.trim());
    if (match) {
      const ready = Number(match[1]);
      const wanted = Number(match[2]);
      if (wanted === 0) return 'neutral';
      if (ready >= wanted) return 'success';
      if (ready === 0) return 'error';
      return 'warning';
    }
  }
  return kubeStatusTone(value);
}
