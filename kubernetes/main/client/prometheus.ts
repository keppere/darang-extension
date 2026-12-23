import type {
  KubePromProvider,
  KubePromRangeRequest,
  KubePromRangeResult,
  KubePromSeriesKey,
  KubePromTestRequest,
  KubePromTestResult
} from '@ext/kubernetes/shared/types';
import {
  aggregateTopPods,
  assertPathPrefix,
  assertProvider,
  assertRange,
  assertTarget,
  normalizePathPrefix,
  nodeUsageBasis,
  promqlCandidates,
  promqlPerPodCandidates,
  rangeSeconds,
  rateWindow,
  rangeStep,
  seriesKeysForTarget
} from '@ext/kubernetes/shared/kubePromql';
import { KubeApiError, describeNetworkError, describeStatus } from './errors';
import type { KubeHttp } from './http';
import { errorMessage } from '@shared/utils/errors';

export interface DiscoveredPromService {
  namespace: string;
  name: string;
  port: number;
}

export const PROMETHEUS_PROVIDERS: Record<
  Exclude<KubePromProvider, 'auto'>,
  { namespace: string; name: string; port: number }
> = {
  lens: { namespace: 'lens-metrics', name: 'prometheus', port: 80 },
  'prometheus-operator': { namespace: 'monitoring', name: 'prometheus-k8s', port: 9090 },
  helm: { namespace: 'monitoring', name: 'prometheus-server', port: 80 },
  'helm-14': {
    namespace: 'monitoring',
    name: 'prometheus-stack-kube-prom-prometheus',
    port: 9090
  },
  stacklight: { namespace: 'stacklight', name: 'prometheus', port: 9090 }
};

export const AUTO_DETECT_CANDIDATES: Array<{ namespace: string; name: string; port: number }> = [
  PROMETHEUS_PROVIDERS['lens'],
  PROMETHEUS_PROVIDERS['prometheus-operator'],
  PROMETHEUS_PROVIDERS['helm'],
  PROMETHEUS_PROVIDERS['helm-14'],
  PROMETHEUS_PROVIDERS['stacklight'],
  { namespace: 'prometheus', name: 'prometheus', port: 9090 },
  { namespace: 'kube-system', name: 'prometheus', port: 9090 }
];

export function getCacheKey(
  provider: KubePromProvider,
  useHttps: boolean,
  pathPrefix: string | undefined
): string {
  const normPrefix = normalizePathPrefix(pathPrefix);
  return `${provider}:${useHttps ? 'https' : 'http'}:${normPrefix}`;
}

export function buildPromProxyPath(
  svc: DiscoveredPromService,
  useHttps: boolean,
  pathPrefix: string | undefined,
  endpoint: 'query' | 'query_range'
): string {
  const scheme = useHttps ? 'https' : 'http';
  const norm = normalizePathPrefix(pathPrefix);
  const prefix = norm ? (norm.startsWith('/') ? norm : `/${norm}`) : '';
  const ref = `${scheme}:${encodeURIComponent(svc.name)}:${svc.port}`;
  return `/api/v1/namespaces/${encodeURIComponent(svc.namespace)}/services/${ref}/proxy${prefix}/api/v1/${endpoint}`;
}

function selectServicePort(
  ports: Array<{ name?: string; port?: number }> | undefined,
  preferredPort: number
): number {
  if (!ports || ports.length === 0) return preferredPort;
  if (ports.length === 1 && typeof ports[0].port === 'number') return ports[0].port;

  const exact = ports.find(p => p.port === preferredPort);
  if (exact?.port) return exact.port;

  const named = ports.find(p => {
    const n = (p.name || '').toLowerCase();
    return n === 'web' || n === 'http' || n === 'http-web' || n.includes('prom');
  });
  if (named?.port) return named.port;

  const std = ports.find(p => p.port === 9090 || p.port === 80);
  if (std?.port) return std.port;

  return ports[0].port ?? preferredPort;
}

export async function probeCandidate(
  http: KubeHttp,
  svc: DiscoveredPromService,
  useHttps: boolean,
  pathPrefix: string | undefined
): Promise<boolean> {
  try {
    const path = buildPromProxyPath(svc, useHttps, pathPrefix, 'query');
    const res = await http.json<{ status?: string }>({
      path,
      query: { query: '1' },
      timeoutMs: 5000
    });
    return res?.status === 'success';
  } catch (err) {
    if ((err as KubeApiError)?.status === 403) {
      throw err;
    }
    return false;
  }
}

export async function resolvePrometheusService(
  http: KubeHttp,
  options: {
    provider: KubePromProvider;
    useHttps: boolean;
    pathPrefix: string | undefined;
    redetect?: boolean;
  },
  cache: Map<string, DiscoveredPromService>
): Promise<DiscoveredPromService | null> {
  assertProvider(options.provider);
  assertPathPrefix(options.pathPrefix);

  const cacheKey = getCacheKey(options.provider, options.useHttps, options.pathPrefix);
  if (options.redetect) {
    cache.delete(cacheKey);
  } else {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }

  if (options.provider !== 'auto') {
    const preset = PROMETHEUS_PROVIDERS[options.provider];
    if (!preset) return null;

    try {
      const svcRes = await http.json<{
        spec?: { ports?: Array<{ name?: string; port?: number }> };
      }>({
        path: `/api/v1/namespaces/${encodeURIComponent(preset.namespace)}/services/${encodeURIComponent(preset.name)}`,
        timeoutMs: 5000
      });

      const port = selectServicePort(svcRes.spec?.ports, preset.port);
      const svc: DiscoveredPromService = { namespace: preset.namespace, name: preset.name, port };

      const ok = await probeCandidate(http, svc, options.useHttps, options.pathPrefix);
      if (ok) {
        cache.set(cacheKey, svc);
        return svc;
      }
      return null;
    } catch (err) {
      if ((err as KubeApiError)?.status === 403) throw err;
      return null;
    }
  }

  // Auto-detect scan
  for (const candidate of AUTO_DETECT_CANDIDATES) {
    try {
      const svcRes = await http.json<{
        spec?: { ports?: Array<{ name?: string; port?: number }> };
      }>({
        path: `/api/v1/namespaces/${encodeURIComponent(candidate.namespace)}/services/${encodeURIComponent(candidate.name)}`,
        timeoutMs: 5000
      });

      const port = selectServicePort(svcRes.spec?.ports, candidate.port);
      const svc: DiscoveredPromService = {
        namespace: candidate.namespace,
        name: candidate.name,
        port
      };

      const ok = await probeCandidate(http, svc, options.useHttps, options.pathPrefix);
      if (ok) {
        cache.set(cacheKey, svc);
        return svc;
      }
    } catch (err) {
      if ((err as KubeApiError)?.status === 403) throw err;
      // Candidate not found or probe failed; continue scan
    }
  }

  // Cluster-wide services listing fallback
  try {
    const listRes = await http.json<{
      items?: Array<{
        metadata?: { name?: string; namespace?: string; labels?: Record<string, string> };
        spec?: { ports?: Array<{ name?: string; port?: number }> };
      }>;
    }>({
      path: '/api/v1/services',
      query: { limit: 500 },
      timeoutMs: 5000
    });

    for (const item of listRes.items ?? []) {
      const name = item.metadata?.name ?? '';
      const ns = item.metadata?.namespace ?? 'default';
      const labels = item.metadata?.labels ?? {};

      const isExcluded = /alertmanager|node-exporter|operator|pushgateway|kube-state/.test(name);
      if (isExcluded) continue;

      const isProm = labels['app.kubernetes.io/name'] === 'prometheus' || /prometheus/.test(name);
      if (!isProm) continue;

      const port = selectServicePort(item.spec?.ports, 9090);
      const svc: DiscoveredPromService = { namespace: ns, name, port };

      const ok = await probeCandidate(http, svc, options.useHttps, options.pathPrefix);
      if (ok) {
        cache.set(cacheKey, svc);
        return svc;
      }
    }
  } catch (err) {
    if ((err as KubeApiError)?.status === 403) throw err;
    // Service listing failed
  }

  return null;
}

export async function getNodeInternalIp(
  http: KubeHttp,
  nodeName: string
): Promise<string | undefined> {
  try {
    const res = await http.json<{
      status?: {
        addresses?: Array<{ type?: string; address?: string }>;
      };
    }>({
      path: `/api/v1/nodes/${encodeURIComponent(nodeName)}`,
      timeoutMs: 5000
    });
    const addr = res?.status?.addresses?.find(a => a.type === 'InternalIP');
    return addr?.address;
  } catch {
    return undefined;
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

interface PromMatrixItem {
  metric?: Record<string, string>;
  values?: Array<[number, string]>;
}

interface PromQueryRangeResponse {
  status: string;
  data?: {
    resultType?: string;
    result?: PromMatrixItem[];
  };
}

/**
 * Execute a range query against Prometheus proxy.
 * If the whole request path + query string is < 1800 bytes, sends GET.
 * Above 1800 bytes, sends POST with application/x-www-form-urlencoded body.
 */
async function executePromqlRange(
  http: KubeHttp,
  path: string,
  promql: string,
  startUnix: number,
  endUnix: number,
  stepSec: number,
  signal?: AbortSignal
): Promise<PromQueryRangeResponse> {
  const qs = new URLSearchParams({
    query: promql,
    start: String(startUnix),
    end: String(endUnix),
    step: String(stepSec)
  }).toString();

  const totalLength = path.length + 1 + qs.length;
  if (totalLength < 1800) {
    return await http.json<PromQueryRangeResponse>({
      path,
      query: {
        query: promql,
        start: startUnix,
        end: endUnix,
        step: stepSec
      },
      signal,
      timeoutMs: 10000
    });
  }

  return await http.json<PromQueryRangeResponse>({
    method: 'POST',
    path,
    body: qs,
    contentType: 'application/x-www-form-urlencoded',
    signal,
    timeoutMs: 10000
  });
}

async function fetchRangeWithFallback(
  http: KubeHttp,
  svc: DiscoveredPromService,
  useHttps: boolean,
  pathPrefix: string | undefined,
  candidates: string[],
  startUnix: number,
  endUnix: number,
  stepSec: number,
  signal?: AbortSignal,
  /** Told which candidate answered, for a caller that says what it measured. */
  onMatch?: (promql: string) => void
): Promise<Map<number, number>> {
  const path = buildPromProxyPath(svc, useHttps, pathPrefix, 'query_range');

  for (const promql of candidates) {
    if (signal?.aborted) break;
    try {
      const res = await executePromqlRange(http, path, promql, startUnix, endUnix, stepSec, signal);

      if (res?.status === 'success' && res.data?.result && res.data.result.length > 0) {
        const tsMap = new Map<number, number>();
        for (const item of res.data.result) {
          for (const [sec, valStr] of item.values ?? []) {
            const num = Number(valStr);
            if (Number.isFinite(num)) {
              tsMap.set(sec, (tsMap.get(sec) ?? 0) + num);
            }
          }
        }
        if (tsMap.size > 0) {
          onMatch?.(promql);
          return tsMap;
        }
      }
    } catch (err) {
      if (err instanceof KubeApiError || (err as KubeApiError).status !== undefined) {
        const status = (err as KubeApiError).status;
        if (status === 403 || status === 404 || status === 503) {
          throw err;
        }
      }
      // Other error: try next fallback query candidate
    }
  }

  return new Map();
}

async function fetchPerPodRangeWithFallback(
  http: KubeHttp,
  svc: DiscoveredPromService,
  useHttps: boolean,
  pathPrefix: string | undefined,
  candidates: string[],
  startUnix: number,
  endUnix: number,
  stepSec: number,
  signal?: AbortSignal
): Promise<Map<string, Map<number, number>>> {
  const path = buildPromProxyPath(svc, useHttps, pathPrefix, 'query_range');

  for (const promql of candidates) {
    if (signal?.aborted) break;
    try {
      const res = await executePromqlRange(http, path, promql, startUnix, endUnix, stepSec, signal);

      if (res?.status === 'success' && res.data?.result && res.data.result.length > 0) {
        const podSeries = new Map<string, Map<number, number>>();
        for (const item of res.data.result) {
          const podName = item.metric?.pod || item.metric?.pod_name;
          if (!podName) continue;
          let valMap = podSeries.get(podName);
          if (!valMap) {
            valMap = new Map<number, number>();
            podSeries.set(podName, valMap);
          }
          for (const [sec, valStr] of item.values ?? []) {
            const num = Number(valStr);
            if (Number.isFinite(num)) {
              valMap.set(sec, (valMap.get(sec) ?? 0) + num);
            }
          }
        }
        if (podSeries.size > 0) {
          return podSeries;
        }
      }
    } catch (err) {
      if (err instanceof KubeApiError || (err as KubeApiError).status !== undefined) {
        const status = (err as KubeApiError).status;
        if (status === 403 || status === 404 || status === 503) {
          throw err;
        }
      }
    }
  }

  return new Map();
}

function formatStatusError(status: number | undefined): string {
  if (status === 403) {
    return 'This account may not read through the service proxy (403 Forbidden).';
  }
  if (status === 404 || status === 503) {
    return `The Prometheus service is not reachable (${status}).`;
  }
  return `Prometheus request failed with HTTP status ${status ?? 'unknown'}.`;
}

export async function queryPromRange(
  http: KubeHttp,
  req: KubePromRangeRequest,
  cache: Map<string, DiscoveredPromService>
): Promise<KubePromRangeResult> {
  assertTarget(req.target);
  assertProvider(req.provider);
  assertRange(req.range);
  assertPathPrefix(req.pathPrefix);

  const cacheKey = getCacheKey(req.provider, req.useHttps, req.pathPrefix);
  const now = Math.floor(Date.now() / 1000);
  const rangeSec = rangeSeconds(req.range);
  const stepSec = rangeStep(rangeSec);
  const endUnix = now;
  // Prometheus evaluates at start, start + step, ...: counting back whole steps from the end makes the last point exactly now, so a
  // week or two months (a step of hours or a day) still ends on the freshest data instead of up to one step before it.
  const startUnix = endUnix - Math.floor(rangeSec / stepSec) * stepSec;

  let svc: DiscoveredPromService | null;
  try {
    svc = await resolvePrometheusService(
      http,
      {
        provider: req.provider,
        useHttps: req.useHttps,
        pathPrefix: req.pathPrefix
      },
      cache
    );
  } catch (err) {
    const status = (err as KubeApiError).status;
    if (status === 403) {
      return {
        available: false,
        reason: 'This account may not read through the service proxy (403 Forbidden).',
        readAt: Date.now(),
        times: [],
        series: {}
      };
    }
    if (status === 404 || status === 503) {
      cache.delete(cacheKey);
      return {
        available: false,
        reason: formatStatusError(status),
        readAt: Date.now(),
        times: [],
        series: {}
      };
    }
    return {
      available: false,
      reason: formatStatusError(status),
      readAt: Date.now(),
      times: [],
      series: {}
    };
  }

  if (!svc) {
    return {
      available: false,
      reason:
        req.provider === 'auto'
          ? 'No Prometheus service could be found in this cluster.'
          : `The Prometheus service for provider "${req.provider}" could not be reached.`,
      readAt: Date.now(),
      times: [],
      series: {}
    };
  }

  const source = `${svc.namespace}/${svc.name}:${svc.port}`;
  const keys = seriesKeysForTarget(req.target);

  let nodeInternalIp: string | undefined;
  if (req.target.kind === 'node') {
    nodeInternalIp = await getNodeInternalIp(http, req.target.node);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20000);

  try {
    const usageBasis: NonNullable<KubePromRangeResult['usageBasis']> = {};
    const seriesResults = await mapLimit(keys, 6, async key => {
      const candidates = promqlCandidates(req.target, key, {
        rateWindow: rateWindow(stepSec),
        filterEmptyContainers: req.filterEmptyContainers,
        nodeInternalIp
      });
      const points = await fetchRangeWithFallback(
        http,
        svc,
        req.useHttps,
        req.pathPrefix,
        candidates,
        startUnix,
        endUnix,
        stepSec,
        controller.signal,
        req.target.kind === 'node' && (key === 'cpu.usage' || key === 'memory.usage')
          ? promql => {
              usageBasis[key === 'cpu.usage' ? 'cpu' : 'memory'] = nodeUsageBasis(promql);
            }
          : undefined
      );
      return { key, points };
    });

    clearTimeout(timeoutId);

    const hasAnyPoints = seriesResults.some(r => r.points.size > 0);
    if (!hasAnyPoints) {
      return {
        available: false,
        reason: 'Prometheus answered but has no data for this target.',
        source,
        readAt: Date.now(),
        times: [],
        series: {}
      };
    }

    // Reference series: series with the most points
    let refPoints: Map<number, number> | undefined;
    let maxCount = -1;
    for (const r of seriesResults) {
      if (r.points.size > maxCount) {
        maxCount = r.points.size;
        refPoints = r.points;
      }
    }

    const times = Array.from(refPoints?.keys() ?? [])
      .sort((a, b) => a - b)
      .map(sec => sec * 1000);

    const series: Partial<Record<KubePromSeriesKey, Array<number | null>>> = {};
    for (const r of seriesResults) {
      series[r.key] = times.map(tsMs => {
        const sec = Math.floor(tsMs / 1000);
        const val = r.points.get(sec);
        return val !== undefined && Number.isFinite(val) ? Number(val) : null;
      });
    }

    // Per-pod CPU and memory breakdown for multi-pod pods targets and namespace targets
    let perPod: Partial<Record<'cpu' | 'memory', Record<string, Array<number | null>>>> | undefined;
    const needsPerPod =
      (req.target.kind === 'pods' && req.target.pods.length >= 2) ||
      req.target.kind === 'namespace';

    if (needsPerPod) {
      const [cpuPerPodMap, memPerPodMap] = await Promise.all([
        fetchPerPodRangeWithFallback(
          http,
          svc,
          req.useHttps,
          req.pathPrefix,
          promqlPerPodCandidates(req.target, 'cpu', {
            rateWindow: rateWindow(stepSec),
            filterEmptyContainers: req.filterEmptyContainers
          }),
          startUnix,
          endUnix,
          stepSec,
          controller.signal
        ),
        fetchPerPodRangeWithFallback(
          http,
          svc,
          req.useHttps,
          req.pathPrefix,
          promqlPerPodCandidates(req.target, 'memory', {
            rateWindow: rateWindow(stepSec),
            filterEmptyContainers: req.filterEmptyContainers
          }),
          startUnix,
          endUnix,
          stepSec,
          controller.signal
        )
      ]);

      const perPodObj: Partial<Record<'cpu' | 'memory', Record<string, Array<number | null>>>> = {};
      if (cpuPerPodMap.size > 0) {
        perPodObj.cpu = aggregateTopPods(cpuPerPodMap, times);
      }
      if (memPerPodMap.size > 0) {
        perPodObj.memory = aggregateTopPods(memPerPodMap, times);
      }
      if (Object.keys(perPodObj).length > 0) {
        perPod = perPodObj;
      }
    }

    return {
      available: true,
      source,
      times,
      series,
      ...(perPod ? { perPod } : {}),
      ...(Object.keys(usageBasis).length > 0 ? { usageBasis } : {}),
      readAt: Date.now()
    };
  } catch (err) {
    clearTimeout(timeoutId);
    controller.abort();
    const status = (err as KubeApiError).status;
    if (status === 404 || status === 503) {
      cache.delete(cacheKey);
    }
    return {
      available: false,
      reason: formatStatusError(status),
      source,
      readAt: Date.now(),
      times: [],
      series: {}
    };
  }
}

function classifyPromProbeError(status: number, body: string, useHttps: boolean): string {
  if (status === 404) {
    return 'The address answered 404: check the path prefix.';
  }

  if (
    useHttps &&
    /server gave HTTP response to HTTPS client|first record does not look like a TLS handshake|tls: handshake failure|wrong version number|WRONG_VERSION_NUMBER|remote error: tls:|oversized record received with length/i.test(
      body
    )
  ) {
    return 'The Service answers HTTP; turn HTTPS off.';
  }
  if (
    !useHttps &&
    /Client sent an HTTP request to an HTTPS server|plain HTTP request was sent to HTTPS|HTTP request to an HTTPS/i.test(
      body
    )
  ) {
    return 'The Service answers HTTPS; turn HTTPS on.';
  }

  if (status === 401 || status === 403) {
    let apiMessage: string | undefined;
    try {
      apiMessage = (JSON.parse(body) as { message?: string }).message;
    } catch {
      // not JSON
    }
    return describeStatus(status, apiMessage);
  }

  if (status === 504) {
    return describeNetworkError({ code: 'ETIMEDOUT' })!.message;
  }
  if (status === 502 || status === 503) {
    if (/connection refused/i.test(body)) {
      return describeNetworkError({ code: 'ECONNREFUSED' })!.message;
    }
    if (/timed?\s*out/i.test(body)) {
      return describeNetworkError({ code: 'ETIMEDOUT' })!.message;
    }
  }

  // Status and our own wording only: a proxy's body is never shown.
  return describeStatus(status);
}

function classifyPromProbeNetworkError(err: unknown, useHttps: boolean): string {
  const code = (err as { code?: string })?.code;
  const msg = (err as Error)?.message || '';

  if (
    useHttps &&
    (code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
      code === 'EPROTO' ||
      /server gave HTTP response to HTTPS client|first record does not look like a TLS handshake|tls: handshake failure|wrong version number|WRONG_VERSION_NUMBER|remote error: tls:/i.test(
        msg
      ))
  ) {
    return 'The Service answers HTTP; turn HTTPS off.';
  }
  if (
    !useHttps &&
    /Client sent an HTTP request to an HTTPS server|plain HTTP request was sent to HTTPS|HTTP request to an HTTPS/i.test(
      msg
    )
  ) {
    return 'The Service answers HTTPS; turn HTTPS on.';
  }

  const net = describeNetworkError(err);
  if (net) return net.message;

  return 'Could not connect to Prometheus.';
}

export async function testPrometheus(
  http: KubeHttp,
  req: KubePromTestRequest,
  cache: Map<string, DiscoveredPromService>
): Promise<KubePromTestResult> {
  assertProvider(req.provider);
  assertPathPrefix(req.pathPrefix);

  const cacheKey = getCacheKey(req.provider, req.useHttps, req.pathPrefix);
  if (req.redetect) {
    cache.delete(cacheKey);
  }

  const startMs = Date.now();

  // `auto` finds the Service by discovery, a preset names it; both then go through the same probe query below.
  let svc: DiscoveredPromService | null = null;
  if (req.provider === 'auto') {
    try {
      svc = await resolvePrometheusService(
        http,
        {
          provider: req.provider,
          useHttps: req.useHttps,
          pathPrefix: req.pathPrefix,
          redetect: req.redetect
        },
        cache
      );
    } catch (err) {
      const status = (err as KubeApiError)?.status;
      if (status === 401 || status === 403) {
        return {
          ok: false,
          latencyMs: Date.now() - startMs,
          error: describeStatus(status, errorMessage(err))
        };
      }
      const net = describeNetworkError(err);
      if (net) {
        return {
          ok: false,
          latencyMs: Date.now() - startMs,
          error: net.message
        };
      }
      return {
        ok: false,
        latencyMs: Date.now() - startMs,
        error: errorMessage(err)
      };
    }

    if (!svc) {
      return {
        ok: false,
        latencyMs: Date.now() - startMs,
        error: 'No Prometheus service could be found in this cluster.'
      };
    }
  }

  const preset = svc || req.provider === 'auto' ? undefined : PROMETHEUS_PROVIDERS[req.provider];
  if (!svc && !preset) {
    return {
      ok: false,
      latencyMs: Date.now() - startMs,
      error: `Unknown provider "${req.provider}".`
    };
  }

  if (svc) {
    // Found by discovery above.
  } else if (!req.redetect && cache.get(cacheKey)) {
    svc = cache.get(cacheKey)!;
  } else {
    try {
      const svcRes = await http.json<{
        spec?: { ports?: Array<{ name?: string; port?: number }> };
      }>({
        path: `/api/v1/namespaces/${encodeURIComponent(preset!.namespace)}/services/${encodeURIComponent(preset!.name)}`,
        timeoutMs: 5000
      });
      const port = selectServicePort(svcRes.spec?.ports, preset!.port);
      svc = { namespace: preset!.namespace, name: preset!.name, port };
    } catch (err) {
      const status = (err as KubeApiError)?.status;
      if (status === 404) {
        return {
          ok: false,
          latencyMs: Date.now() - startMs,
          error: `Service "${preset!.namespace}/${preset!.name}" was not found.`
        };
      }
      if (status === 401 || status === 403) {
        return {
          ok: false,
          latencyMs: Date.now() - startMs,
          error: describeStatus(status, errorMessage(err))
        };
      }
      const net = describeNetworkError(err);
      if (net) {
        return {
          ok: false,
          latencyMs: Date.now() - startMs,
          error: net.message
        };
      }
      return {
        ok: false,
        latencyMs: Date.now() - startMs,
        error: errorMessage(err)
      };
    }
  }

  const source = `${svc.namespace}/${svc.name}:${svc.port}`;
  const path = buildPromProxyPath(svc, req.useHttps, req.pathPrefix, 'query');

  try {
    const res = await http.open({
      path,
      query: { query: '1' },
      timeoutMs: 8000
    });
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const status = res.statusCode ?? 0;

    if (status === 200) {
      let parsed: { status?: string } | undefined;
      try {
        parsed = JSON.parse(body);
      } catch {
        // not JSON
      }
      if (parsed && typeof parsed === 'object' && parsed.status === 'error') {
        return {
          ok: false,
          latencyMs: Date.now() - startMs,
          source,
          error: 'Prometheus answered, but the test query failed.'
        };
      }
      if (parsed && typeof parsed === 'object' && parsed.status === 'success') {
        cache.set(cacheKey, svc);
        return {
          ok: true,
          latencyMs: Date.now() - startMs,
          source
        };
      }
      return {
        ok: false,
        latencyMs: Date.now() - startMs,
        source,
        error: 'It answered, but it is not Prometheus.'
      };
    }

    if (status === 404 || status === 503) {
      cache.delete(cacheKey);
    }
    return {
      ok: false,
      latencyMs: Date.now() - startMs,
      source,
      error: classifyPromProbeError(status, body, req.useHttps)
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startMs,
      source,
      error: classifyPromProbeNetworkError(err, req.useHttps)
    };
  }
}
