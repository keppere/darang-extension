import { useCallback, useEffect, useMemo, useState } from 'react';
import { openMetricsSettings } from '@ext/kubernetes/renderer/metricsSettingsTarget.store';
import { kubeApi } from '@ext/kubernetes/renderer/kube.api';
import {
  isForbiddenReason,
  useMetricsSeries,
  type MetricReading,
  type MetricsScope
} from '@ext/kubernetes/renderer/metricsHistory.store';
import {
  clampRange,
  findPodNamesForObject,
  panelKindFor,
  podResourceTotals,
  type MetricsPanelKind
} from '@ext/kubernetes/renderer/metricsPanels';
import { useKubeMetricsData } from '@ext/kubernetes/renderer/useKubeMetricsData';
import { podsMsResult, singleMsResult, withSpecLimits } from '@ext/kubernetes/renderer/msSeries';
import { useKubeStore } from '@ext/kubernetes/renderer/kube.store';
import { clampCategory, visibleCategories } from '@ext/kubernetes/renderer/promSeries';
import type {
  KubeMetricCategory,
  KubePromRange,
  KubePromTarget
} from '@ext/kubernetes/shared/types';
import { MetricsFooter } from './MetricsFooter';
import { MetricsHeader } from './MetricsHeader';
import { MetricsBody } from './MetricsBody';

export type KubeMetricsPanelProps =
  | {
      clusterId: string;
      /** The object whose metrics are drawn (a Pod, a Node, a workload, a Namespace, a Service, an Ingress). */
      object: Record<string, unknown> | null;
      target?: never;
    }
  | {
      clusterId: string;
      object?: never;
      /** An explicit target (e.g. pods for an application). */
      target: KubePromTarget & { title?: string };
    };

/** Why an object with metrics has no chart: it has no pods (a Service whose selector matches none, an Ingress whose backends have none). */
function nothingToChartText(kind?: string): string {
  if (kind === 'Service') return 'This Service selects no pods, so there is nothing to chart.';
  if (kind === 'Ingress') {
    return "None of this Ingress's backends has pods, so there is nothing to chart.";
  }
  return `${kind ? `This ${kind}` : 'This object'} has no pods, so there is nothing to chart.`;
}

export function KubeMetricsPanel(props: KubeMetricsPanelProps) {
  const { clusterId } = props;
  const object = props.object ?? null;
  const targetProp = props.target;

  const panelKind: MetricsPanelKind | 'target-pods' | null = useMemo(() => {
    if (targetProp) {
      if (targetProp.kind === 'pods') return 'target-pods';
      if (targetProp.kind === 'node') return 'node';
      if (targetProp.kind === 'namespace') return 'namespace';
    }
    if (object) {
      return panelKindFor(object);
    }
    return null;
  }, [targetProp, object]);

  const meta = (object?.metadata as Record<string, unknown> | undefined) ?? {};
  const objName =
    typeof meta.name === 'string'
      ? meta.name
      : targetProp?.kind === 'node'
        ? targetProp.node
        : targetProp?.kind === 'namespace'
          ? targetProp.namespace
          : '';
  const objNamespace =
    typeof meta.namespace === 'string'
      ? meta.namespace
      : targetProp?.kind === 'pods'
        ? targetProp.namespace
        : undefined;

  const [activeCategory, setActiveCategory] = useState<KubeMetricCategory>('cpu');
  const [promRange, setPromRange] = useState<KubePromRange>('1h');
  const [msRangeMs, setMsRangeMs] = useState<number>(5 * 60 * 1000);
  const [relatedPods, setRelatedPods] = useState<Record<string, unknown>[]>([]);
  const [relatedServices, setRelatedServices] = useState<Record<string, unknown>[]>([]);

  const connection = useKubeStore(s => (clusterId ? s.connections[clusterId] : undefined));
  const isReachable = connection?.state !== 'connected' || connection?.reachable?.ok !== false;

  // Load related pods and services for workloads, services, and ingresses. Keyed by what the object is (kind, name, namespace),
  // not by the object itself: a live update of the object must not list the namespace's pods again.
  const needsRelated =
    panelKind === 'workload' || panelKind === 'service' || panelKind === 'ingress';
  useEffect(() => {
    if (!clusterId || !needsRelated) return;

    let current = true;
    const ns = objNamespace;

    async function loadResources() {
      try {
        const podTable = await kubeApi.listResources({
          id: clusterId,
          key: { group: '', version: 'v1', resource: 'pods' },
          namespace: ns,
          withObjects: true
        });
        if (!current) return;
        if (podTable?.objects && Array.isArray(podTable.objects)) {
          setRelatedPods(podTable.objects as Record<string, unknown>[]);
        }

        if (panelKind === 'ingress') {
          const svcTable = await kubeApi.listResources({
            id: clusterId,
            key: { group: '', version: 'v1', resource: 'services' },
            namespace: ns,
            withObjects: true
          });
          if (!current) return;
          if (svcTable?.objects && Array.isArray(svcTable.objects)) {
            setRelatedServices(svcTable.objects as Record<string, unknown>[]);
          }
        }
      } catch {
        // Ignore errors (e.g. cluster closed or permission)
      }
    }

    void loadResources();

    return () => {
      current = false;
    };
  }, [clusterId, needsRelated, panelKind, objName, objNamespace]);

  // Scope for metrics-server
  const scope = useMemo<MetricsScope | null>(() => {
    if (!panelKind) return null;
    if (panelKind === 'node') return { kind: 'nodes' };
    if (panelKind === 'namespace') return { kind: 'pods', namespace: objName };
    if (panelKind === 'target-pods' && targetProp?.kind === 'pods') {
      return { kind: 'pods', namespace: targetProp.namespace };
    }
    return { kind: 'pods', namespace: objNamespace };
  }, [panelKind, objName, objNamespace, targetProp]);

  const { available, reason, series: seriesFn, keys } = useMetricsSeries(clusterId, scope);

  // Find candidate pod names for multi-pod kinds
  const matchingPodNames = useMemo<string[]>(() => {
    if (targetProp?.kind === 'pods') {
      return targetProp.pods;
    }
    if (!object || !panelKind) return [];
    if (panelKind === 'pod') return objName ? [objName] : [];
    if (panelKind === 'node') return [];

    // Synthesize candidate pods from both loaded pods and known store keys
    const candidateMap = new Map<string, Record<string, unknown>>();
    for (const p of relatedPods) {
      const pMeta = p.metadata as Record<string, unknown> | undefined;
      const name = typeof pMeta?.name === 'string' ? pMeta.name : '';
      if (name) candidateMap.set(name, p);
    }

    // Add keys from metrics store as fallback candidates
    for (const key of keys()) {
      const rawName = key.replace(/^pods:([^/]+\/)?/, '');
      if (rawName && !candidateMap.has(rawName)) {
        candidateMap.set(rawName, {
          metadata: {
            name: rawName,
            namespace: objNamespace ?? (panelKind === 'namespace' ? objName : undefined)
          }
        });
      }
    }

    const candidates = Array.from(candidateMap.values());
    return findPodNamesForObject(object, candidates, relatedServices);
  }, [targetProp, object, panelKind, objName, objNamespace, relatedPods, relatedServices, keys]);

  // Prometheus Target
  const promTarget = useMemo<KubePromTarget | null>(() => {
    if (targetProp) {
      if (targetProp.kind === 'pods') {
        return targetProp.pods.length > 0
          ? { kind: 'pods', namespace: targetProp.namespace, pods: targetProp.pods }
          : null;
      }
      return targetProp;
    }
    if (!object || !panelKind) return null;
    if (panelKind === 'node') {
      return objName ? { kind: 'node', node: objName } : null;
    }
    if (panelKind === 'namespace') {
      return objName ? { kind: 'namespace', namespace: objName } : null;
    }
    if (panelKind === 'pod') {
      return objName && objNamespace
        ? { kind: 'pods', namespace: objNamespace, pods: [objName] }
        : null;
    }
    if (objNamespace && matchingPodNames.length > 0) {
      return { kind: 'pods', namespace: objNamespace, pods: matchingPodNames };
    }
    return null;
  }, [targetProp, object, panelKind, objName, objNamespace, matchingPodNames]);

  // Hook for Prometheus data & config
  const {
    config,
    using,
    reason: promReason,
    detecting,
    promDetected,
    detectedSource,
    prom,
    refresh
  } = useKubeMetricsData({
    clusterId,
    target: promTarget,
    range: promRange,
    enabled: Boolean(clusterId && panelKind)
  });

  // Each source keeps its own range (`promRange`, `msRangeMs`), so a switch needs no reset: a range the person chose must never be put
  // back because the source changed under it. Only the category can be one the new source does not have (Network on metrics-server).
  const clampedCategory = clampCategory(activeCategory, config, using);
  if (clampedCategory !== activeCategory) setActiveCategory(clampedCategory);

  // Compute available data span for metrics-server
  const availableSpanMs = useMemo<number>(() => {
    if (!panelKind) return 0;
    let readings: readonly MetricReading[] = [];

    if (panelKind === 'pod') {
      readings = objName ? seriesFn(objName) : [];
    } else if (panelKind === 'node') {
      readings = objName ? seriesFn(objName) : [];
    } else {
      readings = matchingPodNames.flatMap(name => seriesFn(name));
    }

    if (readings.length < 2) return 0;
    let minAt = Infinity;
    let maxAt = -Infinity;
    for (const r of readings) {
      if (r.at < minAt) minAt = r.at;
      if (r.at > maxAt) maxAt = r.at;
    }
    return maxAt > minAt && Number.isFinite(maxAt - minAt) ? maxAt - minAt : 0;
  }, [panelKind, objName, seriesFn, matchingPodNames]);

  const effectiveMsRangeMs = clampRange(msRangeMs, availableSpanMs);

  // The numbers the body draws, whichever the source: metrics-server readings are shaped like a Prometheus result (`msSeries.ts`), and a
  // pod's requests and limits come from its own spec where the source has none.
  const podTotals = useMemo(
    () => (panelKind === 'pod' && object ? podResourceTotals(object) : null),
    [panelKind, object]
  );
  const msResult = useMemo(() => {
    if (using !== 'metrics-server' || !panelKind) return null;
    if (panelKind === 'pod' || panelKind === 'node') {
      return singleMsResult(objName ? seriesFn(objName) : [], effectiveMsRangeMs);
    }
    return podsMsResult(
      matchingPodNames.map(name => ({ name, readings: seriesFn(name) })),
      effectiveMsRangeMs
    );
  }, [using, panelKind, objName, seriesFn, matchingPodNames, effectiveMsRangeMs]);
  const bodyResult = useMemo(() => {
    const result = using === 'prometheus' ? prom.result : msResult;
    return podTotals ? withSpecLimits(result, podTotals) : result;
  }, [using, prom.result, msResult, podTotals]);
  // metrics-server has nothing to draw until its second reading: say so, as a Prometheus read in flight does.
  const bodyLoading = using === 'prometheus' ? prom.loading : msResult === null;

  const handleRefresh = useCallback(() => {
    if (using === 'prometheus') {
      refresh();
    }
  }, [using, refresh]);

  // The settings are a page of the Settings window (Kubernetes → Metrics), opened on this cluster.
  const openSettings = useCallback(() => openMetricsSettings(clusterId), [clusterId]);

  if (!panelKind) {
    return null;
  }

  const isNode = panelKind === 'node';
  const isMultiPodOrNamespace =
    panelKind === 'target-pods' ||
    panelKind === 'namespace' ||
    panelKind === 'workload' ||
    panelKind === 'service' ||
    panelKind === 'ingress';

  const categories = visibleCategories(config, using);

  return (
    <div
      className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-3 select-none"
      data-testid="kube-metrics-panel"
    >
      <MetricsHeader
        visibleCategories={categories}
        activeCategory={activeCategory}
        onCategoryChange={setActiveCategory}
        using={using}
        promRange={promRange}
        onPromRangeChange={setPromRange}
        effectiveMsRangeMs={effectiveMsRangeMs}
        availableSpanMs={availableSpanMs}
        onMsRangeChange={setMsRangeMs}
        onRefresh={handleRefresh}
        onOpenSettings={openSettings}
      />

      {/* Body: none, prometheus, or metrics-server */}
      {using === 'none' ? (
        <div className="text-text-muted flex h-36 items-center justify-center font-mono text-xs">
          Metrics are turned off for this cluster.
        </div>
      ) : using === 'metrics-server' && available === false ? (
        <div className="text-text-muted flex h-36 items-center justify-center font-mono text-xs">
          {isForbiddenReason(reason)
            ? 'Not allowed to read metrics here'
            : isReachable
              ? 'metrics-server is not installed in this cluster'
              : 'Cluster is not reachable'}
        </div>
      ) : using === 'prometheus' && !promTarget ? (
        <div className="text-text-muted flex h-36 items-center justify-center px-4 text-center font-mono text-xs">
          {nothingToChartText(typeof object?.kind === 'string' ? object.kind : undefined)}
        </div>
      ) : (
        <MetricsBody
          result={bodyResult}
          loading={bodyLoading}
          category={activeCategory}
          isNode={isNode}
          isMultiPodOrNamespace={isMultiPodOrNamespace}
          object={object}
        />
      )}

      <MetricsFooter
        using={using}
        sourceConfig={config.source}
        promResult={prom.result}
        promReason={promReason}
        detecting={detecting}
        promDetected={promDetected}
        detectedSource={detectedSource}
        noTarget={!promTarget}
        onOpenSettings={openSettings}
      />
    </div>
  );
}
