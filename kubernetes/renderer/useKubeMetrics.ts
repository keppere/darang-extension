import { useEffect, useMemo, useState } from 'react';
import type { KubeMetricsRow } from '@ext/kubernetes/shared/types';
import { MetricsHistory, type Sample } from './metrics';
import {
  belongsToScope,
  scopeKey,
  useMetricsHistoryStore,
  type MetricsScope
} from './metricsHistory.store';

export interface KubeMetricsState {
  /** Null until the first answer; false when the cluster has no metrics-server (see `reason`). */
  available: boolean | null;
  reason?: string;
  rows: ReadonlyMap<string, KubeMetricsRow>;
  /** The last readings of each object, for sparklines. */
  history: MetricsHistory;
  /** The sum over all rows at each poll: the cluster's (or namespace's) own line. */
  totals: readonly Sample[];
  /** Changes with every poll, so memoised views know to redraw. */
  version: number;
}

const EMPTY_MAP = new Map<string, KubeMetricsRow>();
const EMPTY_TOTALS: readonly Sample[] = [];

/**
 * Current CPU and memory of pods or nodes, polled every 15 s while the view is on screen (and not while the window
 * is hidden), with the last readings kept for sparklines. It stops asking once a cluster says it has no
 * metrics-server. `null` as the kind turns it off.
 *
 * Built as a reader of `metricsHistory.store`, so all tabs and views for a cluster share one poller and one history.
 */
export function useKubeMetrics(
  clusterId: string,
  kind: 'pods' | 'nodes' | null,
  namespace?: string
): KubeMetricsState {
  const scope = useMemo<MetricsScope | null>(
    () => (clusterId && kind ? { kind, namespace } : null),
    [clusterId, kind, namespace]
  );
  const sKey = scope ? scopeKey(scope) : '';

  useEffect(() => {
    if (!clusterId || !kind) return;
    const currentScope: MetricsScope = { kind, namespace };
    const store = useMetricsHistoryStore.getState();
    store.request(clusterId, currentScope);
    return () => {
      store.release(clusterId, currentScope);
    };
  }, [clusterId, kind, namespace]);

  const cluster = useMetricsHistoryStore(s => (clusterId ? s.byCluster[clusterId] : undefined));
  const scopeState = cluster?.scopes[sKey];
  const version = cluster?.version ?? 0;
  const [history] = useState(() => new MetricsHistory());

  return useMemo(() => {
    if (!clusterId || !kind || !scope) {
      history.clear();
      return {
        available: null,
        rows: EMPTY_MAP,
        history,
        totals: EMPTY_TOTALS,
        version: 0
      };
    }

    const available = scopeState?.available ?? null;
    const reason = scopeState?.reason;
    const rows = scopeState?.lastRowsMap ?? EMPTY_MAP;
    const totals = scopeState?.totals ?? EMPTY_TOTALS;

    if (cluster) {
      const entries: Array<[string, readonly Sample[]]> = [];
      for (const [key, samples] of cluster.series.entries()) {
        if (belongsToScope(key, scope)) {
          const mKey = key.replace(/^(pods|nodes):/, '');
          entries.push([mKey, samples]);
        }
      }
      history.loadFromSeries(entries);
    } else {
      history.clear();
    }

    return {
      available,
      reason,
      rows,
      history,
      totals,
      version
    };
  }, [clusterId, kind, scope, scopeState, version, cluster, history]);
}
