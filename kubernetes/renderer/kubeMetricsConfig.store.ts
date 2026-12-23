import { create } from 'zustand';
import type {
  KubeMetricsConfig,
  KubeMetricsSource,
  KubePromProvider
} from '@ext/kubernetes/shared/types';
import {
  ALL_METRIC_CATEGORIES,
  DEFAULT_KUBE_METRICS_CONFIG,
  PROMETHEUS_PROVIDERS,
  validatePathPrefix
} from './metricsProviders';

export const METRICS_CONFIG_STORAGE_KEY = 'darang.kube.metrics';

export const VALID_SOURCES: readonly KubeMetricsSource[] = [
  'auto',
  'prometheus',
  'metrics-server',
  'none'
];

export const VALID_PROVIDERS: readonly KubePromProvider[] = PROMETHEUS_PROVIDERS.map(p => p.id);

export const VALID_REFRESH_SECONDS = [0, 5, 15, 30, 60] as const;

export type ValidRefreshSeconds = (typeof VALID_REFRESH_SECONDS)[number];

/**
 * A config from something that cannot be trusted (what a previous run stored, a patch from the dialog), field by field: a field that
 * is missing or does not fit falls back to `base`, never to a broken value.
 */
export function sanitizeStoredConfig(
  raw: unknown,
  base: KubeMetricsConfig = DEFAULT_KUBE_METRICS_CONFIG
): KubeMetricsConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...base };
  const obj = raw as Record<string, unknown>;
  const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    typeof value === 'string' && (allowed as readonly string[]).includes(value)
      ? (value as T)
      : fallback;

  const prefix = typeof obj.pathPrefix === 'string' ? validatePathPrefix(obj.pathPrefix) : null;
  return {
    source: oneOf(obj.source, VALID_SOURCES, base.source),
    provider: oneOf(obj.provider, VALID_PROVIDERS, base.provider),
    useHttps: typeof obj.useHttps === 'boolean' ? obj.useHttps : base.useHttps,
    pathPrefix: prefix?.ok ? prefix.value : base.pathPrefix,
    refreshSeconds:
      typeof obj.refreshSeconds === 'number' &&
      (VALID_REFRESH_SECONDS as readonly number[]).includes(obj.refreshSeconds)
        ? obj.refreshSeconds
        : base.refreshSeconds,
    hiddenCategories: Array.isArray(obj.hiddenCategories)
      ? ALL_METRIC_CATEGORIES.filter(c => (obj.hiddenCategories as unknown[]).includes(c))
      : base.hiddenCategories,
    filterEmptyContainers:
      typeof obj.filterEmptyContainers === 'boolean'
        ? obj.filterEmptyContainers
        : base.filterEmptyContainers
  };
}

export function readStoredConfigs(): Record<string, KubeMetricsConfig> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const item = localStorage.getItem(METRICS_CONFIG_STORAGE_KEY);
    if (!item) return {};
    const parsed = JSON.parse(item);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const configs: Record<string, KubeMetricsConfig> = {};
    for (const [clusterId, raw] of Object.entries(parsed)) {
      if (clusterId && raw && typeof raw === 'object') {
        configs[clusterId] = sanitizeStoredConfig(raw);
      }
    }
    return configs;
  } catch {
    return {};
  }
}

export function saveStoredConfigs(byCluster: Record<string, KubeMetricsConfig>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(METRICS_CONFIG_STORAGE_KEY, JSON.stringify(byCluster));
  } catch {
    // Storage unavailable or disabled (e.g. private browsing); works without it
  }
}

export interface KubeMetricsConfigStore {
  byCluster: Record<string, KubeMetricsConfig>;
  get: (clusterId: string) => KubeMetricsConfig;
  set: (clusterId: string, patch: Partial<KubeMetricsConfig>) => void;
  reset: (clusterId: string) => void;
  forget: (clusterId: string) => void;
}

export const useKubeMetricsConfigStore = create<KubeMetricsConfigStore>((set, get) => ({
  byCluster: readStoredConfigs(),

  get: (clusterId: string): KubeMetricsConfig => {
    if (!clusterId) return { ...DEFAULT_KUBE_METRICS_CONFIG };
    return get().byCluster[clusterId] ?? { ...DEFAULT_KUBE_METRICS_CONFIG };
  },

  set: (clusterId: string, patch: Partial<KubeMetricsConfig>) => {
    if (!clusterId) return;
    set(state => {
      const current = state.byCluster[clusterId] ?? DEFAULT_KUBE_METRICS_CONFIG;
      // The same checks as for what was stored: a patch can never put a broken value in (the dialog holds a half-typed prefix itself).
      const byCluster = {
        ...state.byCluster,
        [clusterId]: sanitizeStoredConfig({ ...current, ...patch }, current)
      };
      saveStoredConfigs(byCluster);
      return { byCluster };
    });
  },

  reset: (clusterId: string) => {
    if (!clusterId) return;
    set(state => {
      const byCluster = {
        ...state.byCluster,
        [clusterId]: { ...DEFAULT_KUBE_METRICS_CONFIG }
      };
      saveStoredConfigs(byCluster);
      return { byCluster };
    });
  },

  forget: (clusterId: string) => {
    if (!clusterId) return;
    set(state => {
      const byCluster = { ...state.byCluster };
      delete byCluster[clusterId];
      saveStoredConfigs(byCluster);
      return { byCluster };
    });
  }
}));

export function useKubeMetricsConfig(clusterId: string): KubeMetricsConfig {
  return useKubeMetricsConfigStore(
    s => (clusterId ? s.byCluster[clusterId] : undefined) ?? DEFAULT_KUBE_METRICS_CONFIG
  );
}
