import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { kubeApi } from './kube.api';
import type { KubeMetrics, KubeMetricsRow } from '@ext/kubernetes/shared/types';
import { metricKey, type Sample } from './metrics';

export const POLL_MS = 15_000;
export const MAX_SERIES_READINGS = 480; // 2 hours at 15 s
export const MAX_TOTALS = 40;
export const FORGET_AFTER_POLLS = 2;
export const CLUSTER_WIDE_RETRY_INTERVAL = 10;

export interface MetricsScope {
  kind: 'pods' | 'nodes';
  namespace?: string;
}

export interface MetricReading {
  at: number;
  cpuMilli: number;
  memoryBytes: number;
  containers?: Array<{ name: string; cpuMilli: number; memoryBytes: number }>;
}

export interface ScopeMetricsState {
  available: boolean | null;
  reason?: string;
  lastRows: KubeMetricsRow[];
  lastRowsMap: ReadonlyMap<string, KubeMetricsRow>;
  totals: readonly Sample[];
}

export interface ClusterMetricsState {
  version: number;
  scopes: Record<string, ScopeMetricsState | undefined>;
  refCounts: Record<string, number | undefined>;
  series: Map<string, MetricReading[]>;
  missedCounts: Map<string, number>;
  clusterWideForbidden: boolean;
  clusterWideRetryCount: number;
  noMetricsServer: boolean;
}

export interface MetricsSeriesResult {
  available: boolean | null;
  reason?: string;
  version: number;
  series: (key: string) => readonly MetricReading[];
  keys: () => readonly string[];
}

export function scopeKey(scope: MetricsScope): string {
  return scope.kind === 'pods' ? (scope.namespace ? `pods:${scope.namespace}` : 'pods') : 'nodes';
}

export function seriesKey(
  kind: 'pods' | 'nodes',
  item: { namespace?: string; name: string }
): string {
  return kind === 'pods'
    ? item.namespace
      ? `pods:${item.namespace}/${item.name}`
      : `pods:${item.name}`
    : `nodes:${item.name}`;
}

export function belongsToScope(sKey: string, scope: MetricsScope): boolean {
  if (scope.kind === 'nodes') {
    return sKey.startsWith('nodes:');
  }
  if (scope.namespace) {
    return sKey.startsWith(`pods:${scope.namespace}/`);
  }
  return sKey.startsWith('pods:');
}

export function isForbiddenReason(reason?: string): boolean {
  if (!reason) return false;
  const r = reason.toLowerCase();
  return (
    r.includes('may not read') ||
    r.includes('forbidden') ||
    r.includes('403') ||
    r.includes('permission')
  );
}

interface MetricsHistoryStore {
  byCluster: Record<string, ClusterMetricsState | undefined>;
  request: (clusterId: string, scope: MetricsScope) => void;
  release: (clusterId: string, scope: MetricsScope) => void;
  refresh: (clusterId: string) => Promise<void>;
  forget: (clusterId: string) => void;
  recordRead: (clusterId: string, scope: MetricsScope, answer: KubeMetrics) => void;
  recordScopeRows: (
    clusterId: string,
    scope: MetricsScope,
    readAt: number,
    rows: KubeMetricsRow[]
  ) => void;
  setScopeUnavailable: (clusterId: string, scopeKeyStr: string, reason?: string) => void;
  setNoMetricsServer: (clusterId: string, reason?: string) => void;
  setClusterWideForbidden: (clusterId: string, forbidden: boolean, reason?: string) => void;
  setClusterWideRetryCount: (clusterId: string, count: number) => void;
}

class ClusterPoller {
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight = false;
  private stopped = false;
  private rerunNeeded = false;

  constructor(private readonly clusterId: string) {}

  start(): void {
    this.stopped = false;
    void this.poll();
  }

  stop(): void {
    this.stopped = true;
    this.rerunNeeded = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  destroy(): void {
    this.stop();
  }

  onVisible(): void {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.inFlight) {
      void this.poll();
    }
  }

  trigger(): void {
    if (this.stopped) return;
    if (this.inFlight) {
      this.rerunNeeded = true;
    } else {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
      void this.poll();
    }
  }

  schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), POLL_MS);
  }

  async poll(): Promise<void> {
    if (this.stopped) return;
    if (typeof document !== 'undefined' && document.hidden) {
      this.schedule();
      return;
    }
    if (this.inFlight) {
      this.rerunNeeded = true;
      return;
    }
    this.inFlight = true;
    try {
      await executePoll(this.clusterId);
    } finally {
      this.inFlight = false;
      if (this.rerunNeeded && !this.stopped) {
        this.rerunNeeded = false;
        void this.poll();
      } else if (!this.stopped) {
        this.schedule();
      }
    }
  }
}

const pollers = new Map<string, ClusterPoller>();

let visibilityListenerAttached = false;
function ensureVisibilityListener(): void {
  if (typeof document !== 'undefined' && !visibilityListenerAttached) {
    visibilityListenerAttached = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        for (const poller of pollers.values()) {
          poller.onVisible();
        }
      }
    });
  }
}

async function executePoll(clusterId: string): Promise<void> {
  const getActiveKeys = (): string[] => {
    const cl = useMetricsHistoryStore.getState().byCluster[clusterId];
    if (!cl || cl.noMetricsServer) return [];
    return Object.entries(cl.refCounts)
      .filter(([_, count]) => (count ?? 0) > 0)
      .map(([key]) => key);
  };

  const initialActive = getActiveKeys();
  if (initialActive.length === 0) {
    pollers.get(clusterId)?.stop();
    return;
  }

  if (initialActive.includes('nodes')) {
    try {
      const answer = await kubeApi.metrics({ id: clusterId, kind: 'nodes' });
      if (!answer.available) {
        if (isForbiddenReason(answer.reason)) {
          useMetricsHistoryStore.getState().setScopeUnavailable(clusterId, 'nodes', answer.reason);
        } else {
          useMetricsHistoryStore.getState().setNoMetricsServer(clusterId, answer.reason);
          pollers.get(clusterId)?.stop();
          return;
        }
      } else {
        useMetricsHistoryStore.getState().recordRead(clusterId, { kind: 'nodes' }, answer);
      }
    } catch {
      // transient
    }
  }

  if (useMetricsHistoryStore.getState().byCluster[clusterId]?.noMetricsServer) return;

  const activeNow = getActiveKeys();
  const hasClusterWidePods = activeNow.includes('pods');

  if (hasClusterWidePods) {
    const cur = useMetricsHistoryStore.getState().byCluster[clusterId];
    let shouldTryClusterWide = true;
    if (cur?.clusterWideForbidden) {
      const retryCount = (cur.clusterWideRetryCount ?? 0) + 1;
      useMetricsHistoryStore.getState().setClusterWideRetryCount(clusterId, retryCount);
      if (retryCount % CLUSTER_WIDE_RETRY_INTERVAL !== 0) {
        shouldTryClusterWide = false;
      }
    }

    let clusterWideSuccess = false;
    if (shouldTryClusterWide) {
      try {
        const answer = await kubeApi.metrics({ id: clusterId, kind: 'pods' });
        if (!answer.available) {
          if (isForbiddenReason(answer.reason)) {
            useMetricsHistoryStore
              .getState()
              .setClusterWideForbidden(clusterId, true, answer.reason);
          } else {
            useMetricsHistoryStore.getState().setNoMetricsServer(clusterId, answer.reason);
            pollers.get(clusterId)?.stop();
            return;
          }
        } else {
          clusterWideSuccess = true;
          useMetricsHistoryStore.getState().setClusterWideForbidden(clusterId, false);
          useMetricsHistoryStore.getState().recordRead(clusterId, { kind: 'pods' }, answer);
          const currentNamespaceKeys = getActiveKeys().filter(k => k.startsWith('pods:'));
          for (const k of currentNamespaceKeys) {
            const ns = k.slice(5);
            const nsRows = answer.rows.filter(r => r.namespace === ns);
            useMetricsHistoryStore
              .getState()
              .recordScopeRows(clusterId, { kind: 'pods', namespace: ns }, answer.readAt, nsRows);
          }
        }
      } catch {
        // transient
      }
    }

    if (!clusterWideSuccess) {
      const fallbackNamespaceKeys = getActiveKeys().filter(k => k.startsWith('pods:'));
      for (const k of fallbackNamespaceKeys) {
        const ns = k.slice(5);
        try {
          const answer = await kubeApi.metrics({ id: clusterId, kind: 'pods', namespace: ns });
          if (!answer.available) {
            if (isForbiddenReason(answer.reason)) {
              useMetricsHistoryStore.getState().setScopeUnavailable(clusterId, k, answer.reason);
            } else {
              useMetricsHistoryStore.getState().setNoMetricsServer(clusterId, answer.reason);
              pollers.get(clusterId)?.stop();
              return;
            }
          } else {
            useMetricsHistoryStore
              .getState()
              .recordRead(clusterId, { kind: 'pods', namespace: ns }, answer);
          }
        } catch {
          // transient
        }
      }
    }
  } else {
    const namespacePodKeys = getActiveKeys().filter(k => k.startsWith('pods:'));
    for (const k of namespacePodKeys) {
      const ns = k.slice(5);
      try {
        const answer = await kubeApi.metrics({ id: clusterId, kind: 'pods', namespace: ns });
        if (!answer.available) {
          if (isForbiddenReason(answer.reason)) {
            useMetricsHistoryStore.getState().setScopeUnavailable(clusterId, k, answer.reason);
          } else {
            useMetricsHistoryStore.getState().setNoMetricsServer(clusterId, answer.reason);
            pollers.get(clusterId)?.stop();
            return;
          }
        } else {
          useMetricsHistoryStore
            .getState()
            .recordRead(clusterId, { kind: 'pods', namespace: ns }, answer);
        }
      } catch {
        // transient
      }
    }
  }
}

export const useMetricsHistoryStore = create<MetricsHistoryStore>(set => ({
  byCluster: {},

  request: (clusterId, scope) => {
    ensureVisibilityListener();
    const sKey = scopeKey(scope);
    let shouldStartPoller = false;

    set(state => {
      const existing: ClusterMetricsState = state.byCluster[clusterId] ?? {
        version: 0,
        scopes: {},
        refCounts: {},
        series: new Map(),
        missedCounts: new Map(),
        clusterWideForbidden: false,
        clusterWideRetryCount: 0,
        noMetricsServer: false
      };

      const count = (existing.refCounts[sKey] ?? 0) + 1;
      const newRefCounts: Record<string, number | undefined> = {
        ...existing.refCounts,
        [sKey]: count
      };
      const hadNoMetricsServer = existing.noMetricsServer;

      const totalActive = Object.values(newRefCounts).reduce((sum: number, c) => sum + (c ?? 0), 0);
      if (totalActive === 1 || hadNoMetricsServer) {
        shouldStartPoller = true;
      }

      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            refCounts: newRefCounts,
            noMetricsServer: hadNoMetricsServer ? false : existing.noMetricsServer
          }
        }
      };
    });

    let poller = pollers.get(clusterId);
    if (!poller) {
      poller = new ClusterPoller(clusterId);
      pollers.set(clusterId, poller);
    }

    if (shouldStartPoller) {
      poller.start();
    }
  },

  release: (clusterId, scope) => {
    const sKey = scopeKey(scope);
    let shouldStopPoller = false;

    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;

      const count = Math.max(0, (existing.refCounts[sKey] ?? 0) - 1);
      const newRefCounts: Record<string, number | undefined> = {
        ...existing.refCounts,
        [sKey]: count
      };
      const totalActive = Object.values(newRefCounts).reduce((sum: number, c) => sum + (c ?? 0), 0);

      if (totalActive === 0) {
        shouldStopPoller = true;
      }

      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            refCounts: newRefCounts
          }
        }
      };
    });

    if (shouldStopPoller) {
      pollers.get(clusterId)?.stop();
    }
  },

  refresh: async clusterId => {
    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;
      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            noMetricsServer: false,
            clusterWideForbidden: false,
            clusterWideRetryCount: 0
          }
        }
      };
    });

    let poller = pollers.get(clusterId);
    if (!poller) {
      poller = new ClusterPoller(clusterId);
      pollers.set(clusterId, poller);
    }
    await poller.poll();
  },

  forget: clusterId => {
    const poller = pollers.get(clusterId);
    if (poller) {
      poller.destroy();
      pollers.delete(clusterId);
    }
    set(state => {
      if (!state.byCluster[clusterId]) return state;
      const next = { ...state.byCluster };
      delete next[clusterId];
      return { byCluster: next };
    });
  },

  recordRead: (clusterId, scope, answer) => {
    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;

      const readAt = answer.readAt;
      const newSeries = new Map(existing.series);
      const newMissedCounts = new Map(existing.missedCounts);
      const sKey = scopeKey(scope);

      const seenSeriesKeys = new Set<string>();
      for (const row of answer.rows) {
        const k = seriesKey(scope.kind, row);
        seenSeriesKeys.add(k);

        const currentReadings = newSeries.get(k);
        const readings: MetricReading[] = currentReadings ? [...currentReadings] : [];
        readings.push({
          at: readAt,
          cpuMilli: row.cpuMilli,
          memoryBytes: row.memoryBytes,
          ...(row.containers ? { containers: row.containers } : {})
        });
        if (readings.length > MAX_SERIES_READINGS) {
          readings.splice(0, readings.length - MAX_SERIES_READINGS);
        }
        newSeries.set(k, readings);
        newMissedCounts.set(k, 0);
      }

      for (const k of newSeries.keys()) {
        if (belongsToScope(k, scope)) {
          if (!seenSeriesKeys.has(k)) {
            const missed = (newMissedCounts.get(k) ?? 0) + 1;
            if (missed >= FORGET_AFTER_POLLS) {
              newSeries.delete(k);
              newMissedCounts.delete(k);
            } else {
              newMissedCounts.set(k, missed);
            }
          }
        }
      }

      const sc = existing.scopes[sKey];
      const prevTotals = sc?.totals ?? [];
      const sumCpu = answer.rows.reduce((sum, r) => sum + r.cpuMilli, 0);
      const sumMem = answer.rows.reduce((sum, r) => sum + r.memoryBytes, 0);
      const newTotals: Sample[] = [
        ...prevTotals,
        { at: readAt, cpuMilli: sumCpu, memoryBytes: sumMem }
      ].slice(-MAX_TOTALS);

      const newScopes = {
        ...existing.scopes,
        [sKey]: {
          available: true,
          reason: undefined,
          lastRows: answer.rows,
          lastRowsMap: new Map(answer.rows.map(r => [metricKey(r), r])),
          totals: newTotals
        }
      };

      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            version: existing.version + 1,
            series: newSeries,
            missedCounts: newMissedCounts,
            scopes: newScopes
          }
        }
      };
    });
  },

  recordScopeRows: (clusterId, scope, readAt, rows) => {
    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;
      const sKey = scopeKey(scope);
      const sc = existing.scopes[sKey];
      const prevTotals = sc?.totals ?? [];
      const sumCpu = rows.reduce((sum, r) => sum + r.cpuMilli, 0);
      const sumMem = rows.reduce((sum, r) => sum + r.memoryBytes, 0);
      const newTotals: Sample[] = [
        ...prevTotals,
        { at: readAt, cpuMilli: sumCpu, memoryBytes: sumMem }
      ].slice(-MAX_TOTALS);

      const newScopes = {
        ...existing.scopes,
        [sKey]: {
          available: true,
          reason: undefined,
          lastRows: rows,
          lastRowsMap: new Map(rows.map(r => [metricKey(r), r])),
          totals: newTotals
        }
      };

      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            scopes: newScopes
          }
        }
      };
    });
  },

  setScopeUnavailable: (clusterId, sKey, reason) => {
    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;
      const sc = existing.scopes[sKey];
      const newScopes = {
        ...existing.scopes,
        [sKey]: {
          available: false,
          reason,
          lastRows: sc?.lastRows ?? [],
          lastRowsMap: sc?.lastRowsMap ?? new Map(),
          totals: sc?.totals ?? []
        }
      };
      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            version: existing.version + 1,
            scopes: newScopes
          }
        }
      };
    });
  },

  setNoMetricsServer: (clusterId, reason) => {
    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;
      const newScopes = { ...existing.scopes };
      for (const key of Object.keys(newScopes)) {
        const sc = newScopes[key];
        newScopes[key] = {
          available: false,
          reason,
          lastRows: sc?.lastRows ?? [],
          lastRowsMap: sc?.lastRowsMap ?? new Map(),
          totals: sc?.totals ?? []
        };
      }
      for (const key of Object.keys(existing.refCounts)) {
        if (!newScopes[key]) {
          newScopes[key] = {
            available: false,
            reason,
            lastRows: [],
            lastRowsMap: new Map(),
            totals: []
          };
        }
      }
      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            version: existing.version + 1,
            noMetricsServer: true,
            scopes: newScopes
          }
        }
      };
    });
  },

  setClusterWideForbidden: (clusterId, forbidden, reason) => {
    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;
      const sc = existing.scopes['pods'];
      const newScopes = forbidden
        ? {
            ...existing.scopes,
            pods: {
              available: false,
              reason,
              lastRows: sc?.lastRows ?? [],
              lastRowsMap: sc?.lastRowsMap ?? new Map(),
              totals: sc?.totals ?? []
            }
          }
        : existing.scopes;
      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            version: forbidden ? existing.version + 1 : existing.version,
            clusterWideForbidden: forbidden,
            clusterWideRetryCount: forbidden ? 0 : existing.clusterWideRetryCount,
            scopes: newScopes
          }
        }
      };
    });
  },

  setClusterWideRetryCount: (clusterId, count) => {
    set(state => {
      const existing = state.byCluster[clusterId];
      if (!existing) return state;
      return {
        byCluster: {
          ...state.byCluster,
          [clusterId]: {
            ...existing,
            clusterWideRetryCount: count
          }
        }
      };
    });
  }
}));

export function useMetricsSeries(
  clusterId: string,
  scope: MetricsScope | null | undefined
): MetricsSeriesResult {
  const scopeKind = scope?.kind;
  const scopeNs = scope?.namespace;
  const scopeKeyStr = scope ? scopeKey(scope) : '';

  useEffect(() => {
    if (!clusterId || !scopeKind) return;
    const currentScope: MetricsScope = { kind: scopeKind, namespace: scopeNs };
    const store = useMetricsHistoryStore.getState();
    store.request(clusterId, currentScope);
    return () => {
      store.release(clusterId, currentScope);
    };
  }, [clusterId, scopeKind, scopeNs]);

  const cluster = useMetricsHistoryStore(s => (clusterId ? s.byCluster[clusterId] : undefined));
  const scopeState = cluster?.scopes[scopeKeyStr];
  const version = cluster?.version ?? 0;
  const available = scopeState?.available ?? null;
  const reason = scopeState?.reason;

  return useMemo(() => {
    if (!clusterId || !scopeKind) {
      return {
        available: null,
        reason: undefined,
        version: 0,
        series: () => [],
        keys: () => []
      };
    }

    const seriesFn = (key: string): readonly MetricReading[] => {
      const cl = useMetricsHistoryStore.getState().byCluster[clusterId];
      if (!cl) return [];
      const direct = cl.series.get(key);
      if (direct) return direct;
      const prefixed = cl.series.get(
        seriesKey(scopeKind, {
          namespace: scopeNs,
          name: key
        })
      );
      if (prefixed) return prefixed;
      if (scopeKind === 'pods' && key.includes('/')) {
        const [ns, name] = key.split('/');
        const podPrefixed = cl.series.get(`pods:${ns}/${name}`);
        if (podPrefixed) return podPrefixed;
      }
      return [];
    };

    const keysFn = (): readonly string[] => {
      const cl = useMetricsHistoryStore.getState().byCluster[clusterId];
      if (!cl) return [];
      const out: string[] = [];
      const currentScope: MetricsScope = { kind: scopeKind, namespace: scopeNs };
      for (const k of cl.series.keys()) {
        if (belongsToScope(k, currentScope)) {
          out.push(k);
        }
      }
      return out;
    };

    return {
      available,
      reason,
      version,
      series: seriesFn,
      keys: keysFn
    };
  }, [clusterId, scopeKind, scopeNs, version, available, reason]);
}

/** Reset all store state and pollers; exported for tests only. */
export function _resetMetricsHistoryStore(): void {
  for (const poller of pollers.values()) {
    poller.destroy();
  }
  pollers.clear();
  useMetricsHistoryStore.setState({ byCluster: {} });
}
