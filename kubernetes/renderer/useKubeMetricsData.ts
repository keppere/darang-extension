import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { kubeApi } from './kube.api';
import type {
  KubeMetricsConfig,
  KubePromRange,
  KubePromRangeResult,
  KubePromTarget
} from '@ext/kubernetes/shared/types';
import { useKubeMetricsConfig } from './kubeMetricsConfig.store';
import { errorMessage } from '@shared/utils/errors';

export const NO_PROMETHEUS_TTL_MS = 5 * 60 * 1000;

export interface UseKubeMetricsDataOptions {
  clusterId: string;
  target: KubePromTarget | null;
  range: KubePromRange;
  enabled?: boolean;
}

export interface UseKubeMetricsDataResult {
  config: KubeMetricsConfig;
  using: 'prometheus' | 'metrics-server' | 'none';
  reason?: string;
  /** Automatic mode has not heard yet whether the cluster has a Prometheus: say nothing about it. */
  detecting: boolean;
  /** What detection found: `null` until it has answered (or when it does not apply). */
  autoPromAvailable: boolean | null;
  /**
   * Whether the CLUSTER has a Prometheus (found by detection, or seen answering a query): `null` until known. Not the same as
   * `autoPromAvailable`, which also turns false when Prometheus has no data for this one object.
   */
  promDetected: boolean | null;
  /** The Service that answered (`monitoring/prometheus-k8s:9090`), when one did. */
  detectedSource?: string;
  prom: {
    result: KubePromRangeResult | null;
    loading: boolean;
  };
  refresh: () => void;
}

interface CachedUnavailable {
  expiresAt: number;
  result: KubePromRangeResult;
}

// Module-level Map keyed by cluster id + the connection part of the config
const noPrometheusCache = new Map<string, CachedUnavailable>();

/** What detection found for a cluster and how it is reached: a fact about the cluster, shared by every panel, for the same time. */
interface CachedDetection {
  expiresAt: number;
  ok: boolean;
  source?: string;
}
const detectionCache = new Map<string, CachedDetection>();

/** What is already known about a cluster: a detection, or the 5-minute memory of a query that found no Prometheus. */
function rememberedAnswer(connKey: string): CachedDetection | undefined {
  const detected = freshDetection(connKey);
  if (detected) return detected;
  const negative = noPrometheusCache.get(connKey);
  return negative && negative.expiresAt > Date.now()
    ? { expiresAt: negative.expiresAt, ok: false }
    : undefined;
}

function freshDetection(connKey: string): CachedDetection | undefined {
  const cached = detectionCache.get(connKey);
  return cached && cached.expiresAt > Date.now() ? cached : undefined;
}

export function promConnectionKey(
  clusterId: string,
  conn: Pick<KubeMetricsConfig, 'provider' | 'useHttps' | 'pathPrefix' | 'filterEmptyContainers'>
): string {
  return `${clusterId}:${conn.provider}:${conn.useHttps}:${conn.pathPrefix}:${conn.filterEmptyContainers}`;
}

export function forgetPrometheusMemory(clusterId?: string): void {
  if (!clusterId) {
    noPrometheusCache.clear();
    detectionCache.clear();
    return;
  }
  const prefix = `${clusterId}:`;
  for (const cache of [noPrometheusCache, detectionCache] as const) {
    for (const key of cache.keys()) {
      if (key.startsWith(prefix) || key === clusterId) {
        cache.delete(key);
      }
    }
  }
}

export function _resetPrometheusMemory(): void {
  noPrometheusCache.clear();
  detectionCache.clear();
}

/**
 * Data hook for cluster metrics: selects the source (prometheus, metrics-server, none),
 * polls Prometheus at the cluster's refresh interval (with 5-minute memory when unavailable and
 * pausing while hidden), and returns the current Prometheus range result.
 */
export function useKubeMetricsData({
  clusterId,
  target,
  range,
  enabled = true
}: UseKubeMetricsDataOptions): UseKubeMetricsDataResult {
  const config = useKubeMetricsConfig(clusterId);
  const connKey = promConnectionKey(clusterId, config);
  // A cluster already asked about answers at once, so a second panel never starts on "looking for Prometheus".
  const remembered = config.source === 'auto' ? rememberedAnswer(connKey) : undefined;
  const [promResult, setPromResult] = useState<KubePromRangeResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoPromAvailable, setAutoPromAvailable] = useState<boolean | null>(
    remembered ? remembered.ok : null
  );
  const [detectedSource, setDetectedSource] = useState<string | undefined>(remembered?.source);
  const [promDetected, setPromDetected] = useState<boolean | null>(
    remembered ? remembered.ok : null
  );
  const [refreshIndex, setRefreshIndex] = useState(0);

  /** A query for a target has answered: that answer is authoritative about the cluster, and detection no longer overrides it. */
  const queried = useRef(false);
  const generation = useRef(0);
  // The query reads the latest target and config when it fires; only their keys restart it.
  const latestTarget = useEffectEvent(() => target);
  const latestConfig = useEffectEvent(() => config);

  const targetKey = target ? JSON.stringify(target) : '';
  const isPrometheusActive = Boolean(
    enabled &&
    clusterId &&
    targetKey &&
    (config.source === 'prometheus' || config.source === 'auto')
  );
  // What a Prometheus answer is about. A different range of the same target keeps the answer on screen until the new one lands, and
  // never changes which source is drawn: a person who clicks 6 h must not be sent to metrics-server and back.
  const subject = isPrometheusActive ? `${clusterId}:${targetKey}:${connKey}:${config.source}` : '';
  const [answeredSubject, setAnsweredSubject] = useState('');
  if (answeredSubject !== subject) {
    setAnsweredSubject(subject);
    setPromResult(null);
  }

  const refresh = useCallback(() => {
    forgetPrometheusMemory(clusterId);
    setRefreshIndex(n => n + 1);
  }, [clusterId]);

  useEffect(() => {
    // Whether the cluster has a Prometheus is a fact about the cluster, not about one target: the detection effect below owns it.
    if (!isPrometheusActive) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- loading, answers and detection mirror a polling fetch against a module-level cache (Date.now, shared across panels); deriving them in render would read both there
      setLoading(false);
      return;
    }

    // Check 5-minute memory for auto mode
    if (config.source === 'auto') {
      const cached = noPrometheusCache.get(connKey);
      if (cached && cached.expiresAt > Date.now()) {
        setPromResult(cached.result);
        setAutoPromAvailable(false);
        setLoading(false);

        if (config.refreshSeconds > 0) {
          const remainingMs = Math.max(0, cached.expiresAt - Date.now());
          const expiryTimer = setTimeout(() => {
            setRefreshIndex(n => n + 1);
          }, remainingMs);
          return () => clearTimeout(expiryTimer);
        }
        return;
      }
    }

    let cancelled = false;
    const mine = ++generation.current;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let tickSkipped = false;

    setLoading(true);

    const schedulePoll = (delayMs: number) => {
      if (cancelled || mine !== generation.current) return;
      if (config.refreshSeconds <= 0 && delayMs !== NO_PROMETHEUS_TTL_MS) return;
      if (pollTimer) clearTimeout(pollTimer);

      pollTimer = setTimeout(() => {
        if (typeof document !== 'undefined' && document.hidden) {
          tickSkipped = true;
          schedulePoll(config.refreshSeconds > 0 ? config.refreshSeconds * 1000 : delayMs);
          return;
        }
        void runFetch(true);
      }, delayMs);
    };

    const runFetch = async (isPoll = false) => {
      if (cancelled || mine !== generation.current) return;
      if (inFlight) return;
      inFlight = true;

      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = undefined;
      }

      if (!isPoll) {
        setLoading(true);
      }

      const currentTarget = latestTarget();
      if (!currentTarget) {
        inFlight = false;
        setLoading(false);
        return;
      }

      const currentConfig = latestConfig();

      try {
        const res = await kubeApi.promRange({
          id: clusterId,
          target: currentTarget,
          range,
          provider: currentConfig.provider,
          useHttps: currentConfig.useHttps,
          pathPrefix: currentConfig.pathPrefix,
          filterEmptyContainers: currentConfig.filterEmptyContainers
        });

        if (cancelled || mine !== generation.current) return;

        if (res.available) {
          noPrometheusCache.delete(connKey);
          queried.current = true;
          setPromDetected(true);
          setAutoPromAvailable(true);
          setPromResult(res);
          setLoading(false);

          if (config.refreshSeconds > 0) {
            schedulePoll(config.refreshSeconds * 1000);
          }
        } else {
          // Only "there is no Prometheus here" (or it may not be read) is true of every target. An answer that names its
          // `source` found one that has nothing for this target: another target may still have data, so it is not remembered.
          if (!res.source) {
            noPrometheusCache.set(connKey, {
              expiresAt: Date.now() + NO_PROMETHEUS_TTL_MS,
              result: res
            });
          }
          queried.current = true;
          // Named a Service: Prometheus is there, it just has nothing for this target. No Service: there is none.
          setPromDetected(Boolean(res.source));
          setAutoPromAvailable(false);
          setPromResult(res);
          setLoading(false);

          if (config.refreshSeconds > 0) {
            schedulePoll(NO_PROMETHEUS_TTL_MS);
          }
        }
      } catch (err) {
        if (cancelled || mine !== generation.current) return;

        const errMsg = errorMessage(err);
        const errResult: KubePromRangeResult = {
          available: false,
          reason: errMsg,
          times: [],
          series: {},
          readAt: Date.now()
        };

        noPrometheusCache.set(connKey, {
          expiresAt: Date.now() + NO_PROMETHEUS_TTL_MS,
          result: errResult
        });
        queried.current = true;
        // The query failed (a timeout, a 500): that says nothing about whether the cluster has a Prometheus, so a detected one stays detected.
        setPromDetected(prev => (prev === true ? true : false));
        setAutoPromAvailable(false);
        setPromResult(errResult);
        setLoading(false);

        if (config.refreshSeconds > 0) {
          schedulePoll(NO_PROMETHEUS_TTL_MS);
        }
      } finally {
        inFlight = false;
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden && tickSkipped) {
        tickSkipped = false;
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = undefined;
        }
        void runFetch(true);
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    void runFetch(false);

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [
    isPrometheusActive,
    clusterId,
    targetKey,
    range,
    connKey,
    config.source,
    config.refreshSeconds,
    enabled,
    refreshIndex
  ]);

  // Detection: does this cluster have a Prometheus, and which Service? Asked once per cluster and connection (shared through
  // `detectionCache`), with or without a target: a Service with no pods has nothing to chart but the cluster still has a Prometheus.
  useEffect(() => {
    if (!enabled || !clusterId || config.source !== 'auto') return;
    const cached = freshDetection(connKey);
    if (cached) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- see the query effect above: the shared detection cache answers synchronously
      setAutoPromAvailable(cached.ok);
      setPromDetected(cached.ok);
      setDetectedSource(cached.source);
      return;
    }
    // The 5-minute memory of "there is no Prometheus here" (kept by the query) answers too.
    const negative = noPrometheusCache.get(connKey);
    if (negative && negative.expiresAt > Date.now()) {
      setAutoPromAvailable(false);
      setPromDetected(false);
      setDetectedSource(undefined);
      return;
    }
    queried.current = false;
    setAutoPromAvailable(null);
    setPromDetected(null);
    setDetectedSource(undefined);
    let cancelled = false;
    // Inside a promise: a bridge that cannot ask (or throws at once) must never break the page that only wanted a footer.
    (async () =>
      kubeApi.promTest({
        id: clusterId,
        provider: config.provider,
        useHttps: config.useHttps,
        pathPrefix: config.pathPrefix,
        filterEmptyContainers: config.filterEmptyContainers
      }))()
      .then(res => {
        // No answer (nothing to ask), or a query already answered for this cluster: the query is the better witness.
        if (cancelled || !res) return;
        // A "no" that arrives after a query found Prometheus is a stale or failed probe: it must not flip the footer or be remembered.
        if (!res.ok && queried.current) return;
        detectionCache.set(connKey, {
          expiresAt: Date.now() + NO_PROMETHEUS_TTL_MS,
          ok: res.ok,
          source: res.ok ? res.source : undefined
        });
        setPromDetected(res.ok);
        setDetectedSource(res.ok ? res.source : undefined);
        if (queried.current) return;
        setAutoPromAvailable(res.ok);
      })
      .catch(() => {
        // Could not ask: not remembered, so the next panel asks again; for now there is nothing to announce but metrics-server.
        if (!cancelled && !queried.current) {
          setAutoPromAvailable(false);
          setPromDetected(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    clusterId,
    config.source,
    config.provider,
    config.useHttps,
    config.pathPrefix,
    config.filterEmptyContainers,
    connKey,
    refreshIndex
  ]);

  let using: 'prometheus' | 'metrics-server' | 'none';
  let reason: string | undefined;

  if (config.source === 'none') {
    using = 'none';
    reason = undefined;
  } else if (config.source === 'metrics-server') {
    using = 'metrics-server';
    reason = undefined;
  } else if (config.source === 'prometheus') {
    using = 'prometheus';
    if (promResult && !promResult.available) {
      reason = promResult.reason;
    }
  } else {
    // config.source === 'auto'
    if (autoPromAvailable === true) {
      using = 'prometheus';
      reason = undefined;
    } else {
      using = 'metrics-server';
      if (autoPromAvailable === false) {
        reason = 'No Prometheus found, showing metrics-server';
      }
    }
  }

  return {
    config,
    using,
    reason,
    detecting:
      Boolean(enabled && clusterId) && config.source === 'auto' && autoPromAvailable === null,
    autoPromAvailable,
    promDetected,
    detectedSource,
    prom: {
      result: promResult,
      loading
    },
    refresh
  };
}
