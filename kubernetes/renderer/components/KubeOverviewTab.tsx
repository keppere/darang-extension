import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openMetricsSettings } from '../metricsSettingsTarget.store';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import type { KubeResourceInfo, KubeTableResult } from '@ext/kubernetes/shared/types';
import { useMetricsSeries, seriesKey, useMetricsHistoryStore } from '../metricsHistory.store';
import { sumSeries, rangeOf } from '../metrics';
import { useReReadOnRecovery } from '../useReReadOnRecovery';
import { openKubeKind } from '../openKubeObject';
import { summarizeCluster, type OverviewTables, type NodeFilter } from '../overview';
import {
  OverviewHeader,
  OverviewGauges,
  OverviewSummaryCards,
  OverviewHistory,
  OverviewTopConsumers,
  OverviewNodes,
  OverviewAttention,
  OverviewWarnings
} from './overview';
import { errorMessage } from '@shared/utils/errors';

const RANGE_MS: Record<string, number> = {
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '2h': 120 * 60 * 1000
};

const INTERVAL_MS: Record<string, number> = {
  '5s': 5000,
  '15s': 15000,
  '30s': 30000,
  '60s': 60000
};

/**
 * Cluster Overview page: health, capacity gauges, workload summary, top consumers, nodes and warnings.
 * All derived from live cluster data and scoped metrics.
 */
export function KubeOverviewTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const connection = useKubeStore(s => s.connections[clusterId]);
  const resources = useKubeStore(s => s.resources[clusterId]);

  // Controls state
  const [nodeFilter, setNodeFilter] = useState<NodeFilter>('all');
  const [timeRange, setTimeRange] = useState<string>('1h');
  const [refreshInterval, setRefreshInterval] = useState<string>('30s');

  // Fetch state
  const [tables, setTables] = useState<OverviewTables>({});
  const [tableErrors, setTableErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [clusterError, setClusterError] = useState('');
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  // Scoped metrics subscriptions
  const nodeMetrics = useMetricsSeries(clusterId, { kind: 'nodes' });
  useMetricsSeries(clusterId, { kind: 'pods' });

  const clusterMetrics = useMetricsHistoryStore(s =>
    clusterId ? s.byCluster[clusterId] : undefined
  );
  const nodeLastRows = clusterMetrics?.scopes['nodes']?.lastRowsMap;
  const podLastRows = clusterMetrics?.scopes['pods']?.lastRowsMap;

  const reachable = useKubeStore(s =>
    clusterId ? s.connections[clusterId]?.reachable : undefined
  );
  const isReachable = connection?.state !== 'connected' || reachable?.ok !== false;

  const latest = useRef(0);

  // Reading a cluster for the first time (or another one) starts from here, in the same render.
  const [startedFor, setStartedFor] = useState('');
  if (startedFor !== clusterId) {
    setStartedFor(clusterId);
    if (clusterId) {
      setLoading(true);
      setClusterError('');
    }
  }

  const read = useCallback(async () => {
    const mine = ++latest.current;
    if (!clusterId) return;

    const newTables: OverviewTables = {};
    const newErrors: Record<string, string> = {};

    // 1. Nodes
    const pNodes = kubeApi
      .listResources({
        id: clusterId,
        key: { group: '', version: 'v1', resource: 'nodes' },
        limit: 500,
        withObjects: true
      })
      .then(t => {
        newTables.nodes = t;
      })
      .catch(err => {
        newErrors.nodes = errorMessage(err);
      });

    // 2. Pods (paged up to 5000)
    const pPods = (async () => {
      try {
        let allPods: KubeTableResult | undefined;
        let continueToken: string | undefined;
        let remainingCount = 0;

        for (let page = 0; page < 5; page++) {
          const res = await kubeApi.listResources({
            id: clusterId,
            key: { group: '', version: 'v1', resource: 'pods' },
            limit: 1000,
            continue: continueToken,
            withObjects: true
          });

          if (!allPods) {
            allPods = {
              ...res,
              rows: [...res.rows],
              refs: [...res.refs],
              objects: res.objects ? [...res.objects] : []
            };
          } else {
            allPods.rows.push(...res.rows);
            allPods.refs.push(...res.refs);
            if (res.objects && allPods.objects) {
              allPods.objects.push(...res.objects);
            }
          }

          continueToken = res.continue;
          remainingCount = res.remaining ?? 0;
          if (!continueToken || (allPods.objects?.length ?? 0) >= 5000) break;
        }

        if (allPods) {
          allPods.remaining = remainingCount;
          allPods.continue = continueToken;
          newTables.pods = allPods;
        }
      } catch (err) {
        newErrors.pods = errorMessage(err);
      }
    })();

    // 3. Deployments
    const pDeployments = kubeApi
      .listResources({
        id: clusterId,
        key: { group: 'apps', version: 'v1', resource: 'deployments' },
        limit: 500,
        withObjects: true
      })
      .then(t => {
        newTables.deployments = t;
      })
      .catch(err => {
        newErrors.deployments = errorMessage(err);
      });

    // 4. StatefulSets
    const pStatefulSets = kubeApi
      .listResources({
        id: clusterId,
        key: { group: 'apps', version: 'v1', resource: 'statefulsets' },
        limit: 500,
        withObjects: true
      })
      .then(t => {
        newTables.statefulsets = t;
      })
      .catch(err => {
        newErrors.statefulsets = errorMessage(err);
      });

    // 5. DaemonSets
    const pDaemonSets = kubeApi
      .listResources({
        id: clusterId,
        key: { group: 'apps', version: 'v1', resource: 'daemonsets' },
        limit: 500,
        withObjects: true
      })
      .then(t => {
        newTables.daemonsets = t;
      })
      .catch(err => {
        newErrors.daemonsets = errorMessage(err);
      });

    // 6. Jobs
    const pJobs = kubeApi
      .listResources({
        id: clusterId,
        key: { group: 'batch', version: 'v1', resource: 'jobs' },
        limit: 500,
        withObjects: true
      })
      .then(t => {
        newTables.jobs = t;
      })
      .catch(err => {
        newErrors.jobs = errorMessage(err);
      });

    // 7. PersistentVolumeClaims
    const pPvcs = kubeApi
      .listResources({
        id: clusterId,
        key: { group: '', version: 'v1', resource: 'persistentvolumeclaims' },
        limit: 500,
        withObjects: true
      })
      .then(t => {
        newTables.persistentvolumeclaims = t;
      })
      .catch(err => {
        newErrors.persistentvolumeclaims = errorMessage(err);
      });

    // 8. Namespaces
    const pNamespaces = kubeApi
      .listResources({
        id: clusterId,
        key: { group: '', version: 'v1', resource: 'namespaces' },
        limit: 500
      })
      .then(t => {
        newTables.namespaces = t;
      })
      .catch(err => {
        newErrors.namespaces = errorMessage(err);
      });

    // 9. Events
    const pEvents = kubeApi
      .listResources({
        id: clusterId,
        key: { group: '', version: 'v1', resource: 'events' },
        limit: 500,
        withObjects: true
      })
      .then(t => {
        newTables.events = t;
      })
      .catch(err => {
        newErrors.events = errorMessage(err);
      });

    await Promise.all([
      pNodes,
      pPods,
      pDeployments,
      pStatefulSets,
      pDaemonSets,
      pJobs,
      pPvcs,
      pNamespaces,
      pEvents
    ]);

    if (mine !== latest.current) return;

    if (Object.keys(newTables).length === 0) {
      const isReachableNow =
        useKubeStore.getState().connections[clusterId]?.reachable?.ok !== false;
      if (isReachableNow) {
        setClusterError(Object.values(newErrors)[0] ?? 'Could not read this cluster.');
      }
    } else {
      setTables(newTables);
      setTableErrors(newErrors);
      setLastUpdated(Date.now());
    }
    setLoading(false);
  }, [clusterId]);

  /** A read the person or a timer asked for: the page shows it is reading. */
  const load = useCallback(() => {
    setLoading(true);
    setClusterError('');
    return read();
  }, [read]);

  useReReadOnRecovery(clusterId, load);

  useEffect(() => {
    // Run inside an async closure: what it sets lands after the read, not during the effect.
    void (async () => read())();
  }, [read]);

  // Refresh interval timer
  useEffect(() => {
    if (refreshInterval === 'off') return;
    const ms = INTERVAL_MS[refreshInterval] ?? 30000;
    const timer = setInterval(() => {
      void load();
    }, ms);
    return () => clearInterval(timer);
  }, [refreshInterval, load]);

  // Pure model summary
  const overview = useMemo(
    () =>
      summarizeCluster(tables, {
        nodeFilter,
        nodeMetrics: nodeLastRows,
        podMetrics: podLastRows
      }),
    [tables, nodeFilter, nodeLastRows, podLastRows]
  );

  // History timeline series calculated from metrics store for filtered nodes
  const { historyTimes, historyCpu, historyMemory, latestUsageCpu, latestUsageMem } =
    useMemo(() => {
      const list = overview.nodes?.list ?? [];
      const nodeNames = list.map(r => String(r.Name));

      const seriesList = nodeNames
        .map(name => nodeMetrics.series(seriesKey('nodes', { name })))
        .filter(s => s.length > 0);

      const summed = sumSeries(seriesList);
      const ms = RANGE_MS[timeRange] ?? 60 * 60 * 1000;
      const ranged = rangeOf(summed, ms);

      const last = summed.length > 0 ? summed[summed.length - 1] : undefined;

      return {
        historyTimes: ranged.map(r => r.at),
        historyCpu: ranged.map(r => r.cpuMilli),
        historyMemory: ranged.map(r => r.memoryBytes),
        latestUsageCpu: last?.cpuMilli,
        latestUsageMem: last?.memoryBytes
      };
    }, [overview.nodes?.list, nodeMetrics, timeRange]);

  const handleOpenKind = useCallback(
    (group: string, resource: string) => {
      const info = resources?.find(r => r.group === group && r.resource === resource);
      if (info) {
        openKubeKind(clusterId, info);
      } else {
        const fallbackInfo: KubeResourceInfo = {
          group,
          version: 'v1',
          resource,
          kind: resource.charAt(0).toUpperCase() + resource.slice(1),
          singular: resource.replace(/s$/, ''),
          namespaced: resource !== 'nodes' && resource !== 'namespaces',
          verbs: ['list'],
          shortNames: []
        };
        openKubeKind(clusterId, fallbackInfo);
      }
    },
    [clusterId, resources]
  );

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col overflow-y-auto">
      {/* 1. Header */}
      <OverviewHeader
        clusterName={cluster?.name ?? 'Cluster'}
        serverInfo={[connection?.serverVersion, cluster?.serverUrl].filter(Boolean).join(' · ')}
        readOnly={cluster?.readOnly}
        nodeFilter={nodeFilter}
        onNodeFilterChange={setNodeFilter}
        allNodeNames={overview.nodes?.allNodeNames ?? []}
        timeRange={timeRange}
        onTimeRangeChange={setTimeRange}
        refreshInterval={refreshInterval}
        onRefreshIntervalChange={setRefreshInterval}
        loading={loading}
        onRefresh={() => void load()}
        lastUpdated={lastUpdated}
        metricsAvailable={nodeMetrics.available}
        metricsReason={nodeMetrics.reason}
        clusterError={clusterError}
        isReachable={isReachable}
        onOpenMetricsSettings={() => openMetricsSettings(clusterId)}
      />

      <div className={`flex min-w-0 flex-col gap-4 p-4 ${!isReachable ? 'opacity-50' : ''}`}>
        {/* 2. Gauges */}
        <OverviewGauges
          cpu={{
            usageMilli: latestUsageCpu,
            requestsMilli: overview.pods?.requestsCpu,
            limitsMilli: overview.pods?.limitsCpu,
            allocatableMilli: overview.nodes?.allocatableCpu,
            capacityMilli: overview.nodes?.capacityCpu,
            hasMore: overview.pods?.hasMore
          }}
          memory={{
            usageBytes: latestUsageMem,
            requestsBytes: overview.pods?.requestsMemory,
            limitsBytes: overview.pods?.limitsMemory,
            allocatableBytes: overview.nodes?.allocatableMemory,
            capacityBytes: overview.nodes?.capacityMemory,
            hasMore: overview.pods?.hasMore
          }}
          pods={{
            running: overview.pods?.running,
            scheduled: overview.pods?.scheduled,
            allocatable: overview.nodes?.allocatablePods,
            capacity: overview.nodes?.capacityPods
          }}
          error={tableErrors.nodes}
          isWithoutMetrics={nodeMetrics.available === false}
        />

        {/* 3. Summary cards */}
        <OverviewSummaryCards
          nodes={overview.nodes}
          pods={overview.pods}
          deployments={overview.deployments}
          statefulsets={overview.statefulsets}
          daemonsets={overview.daemonsets}
          jobs={overview.jobs}
          persistentvolumeclaims={overview.persistentvolumeclaims}
          namespaces={overview.namespaces}
          warnings={overview.warnings}
          errors={tableErrors}
          onOpenKind={handleOpenKind}
        />

        {/* 4. History */}
        <OverviewHistory
          times={historyTimes}
          cpuMilliValues={historyCpu}
          memoryByteValues={historyMemory}
          allocatableCpuMilli={overview.nodes?.allocatableCpu}
          allocatableMemoryBytes={overview.nodes?.allocatableMemory}
        />

        {/* 5. Top consumers */}
        <OverviewTopConsumers clusterId={clusterId} topConsumers={overview.topConsumers} />

        {/* 6. Nodes */}
        <OverviewNodes
          clusterId={clusterId}
          rows={overview.nodes?.list}
          links={overview.nodes?.links}
          error={tableErrors.nodes}
        />

        {/* 7. Needs attention & Warnings feed */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <OverviewAttention clusterId={clusterId} items={overview.attention} />
          <OverviewWarnings
            clusterId={clusterId}
            feed={overview.warningsFeed}
            error={tableErrors.events}
          />
        </div>
      </div>
    </div>
  );
}
