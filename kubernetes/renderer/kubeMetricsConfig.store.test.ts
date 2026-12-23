// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_KUBE_METRICS_CONFIG } from './metricsProviders';
import {
  METRICS_CONFIG_STORAGE_KEY,
  readStoredConfigs,
  sanitizeStoredConfig,
  saveStoredConfigs,
  useKubeMetricsConfig,
  useKubeMetricsConfigStore
} from './kubeMetricsConfig.store';

describe('kubeMetricsConfig.store', () => {
  beforeEach(() => {
    localStorage.clear();
    useKubeMetricsConfigStore.setState({ byCluster: {} });
  });

  describe('defaults and per-cluster isolation', () => {
    it('returns default config when cluster has no stored entry', () => {
      const config = useKubeMetricsConfigStore.getState().get('unknown-cluster');
      expect(config).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
    });

    it('isolates configuration per cluster', () => {
      const { set, get } = useKubeMetricsConfigStore.getState();
      set('cluster-a', { source: 'prometheus', refreshSeconds: 30 });
      set('cluster-b', { source: 'metrics-server', refreshSeconds: 5 });

      expect(get('cluster-a').source).toBe('prometheus');
      expect(get('cluster-a').refreshSeconds).toBe(30);

      expect(get('cluster-b').source).toBe('metrics-server');
      expect(get('cluster-b').refreshSeconds).toBe(5);

      expect(get('cluster-c')).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
    });

    it('patches specific fields while retaining other fields', () => {
      const { set, get } = useKubeMetricsConfigStore.getState();
      set('cluster-a', { useHttps: true });
      expect(get('cluster-a').useHttps).toBe(true);
      expect(get('cluster-a').source).toBe('auto');

      set('cluster-a', { pathPrefix: '/prom' });
      expect(get('cluster-a').useHttps).toBe(true);
      expect(get('cluster-a').pathPrefix).toBe('/prom');
    });
  });

  describe('persistence round trip', () => {
    it('saves changes to localStorage and reads them back', () => {
      const { set } = useKubeMetricsConfigStore.getState();
      set('cluster-1', {
        source: 'prometheus',
        provider: 'helm',
        useHttps: true,
        pathPrefix: '/prom',
        refreshSeconds: 60,
        hiddenCategories: ['network', 'filesystem'],
        filterEmptyContainers: true
      });

      const raw = localStorage.getItem(METRICS_CONFIG_STORAGE_KEY);
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw!);
      expect(parsed['cluster-1']).toBeDefined();
      expect(parsed['cluster-1'].source).toBe('prometheus');
      expect(parsed['cluster-1'].provider).toBe('helm');
      expect(parsed['cluster-1'].pathPrefix).toBe('/prom');

      const restored = readStoredConfigs();
      expect(restored['cluster-1']).toEqual({
        source: 'prometheus',
        provider: 'helm',
        useHttps: true,
        pathPrefix: '/prom',
        refreshSeconds: 60,
        hiddenCategories: ['network', 'filesystem'],
        filterEmptyContainers: true
      });
    });
  });

  describe('corrupt stored values and storage errors', () => {
    it('sanitizes non-object and null values', () => {
      expect(sanitizeStoredConfig(null)).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
      expect(sanitizeStoredConfig(undefined)).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
      expect(sanitizeStoredConfig('string')).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
      expect(sanitizeStoredConfig([1, 2])).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
    });

    it('sanitizes wrong types field by field', () => {
      const corrupt = {
        source: 123,
        provider: false,
        useHttps: 'true',
        pathPrefix: 456,
        refreshSeconds: '15',
        hiddenCategories: 'none',
        filterEmptyContainers: 'no'
      };
      expect(sanitizeStoredConfig(corrupt)).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
    });

    it('ignores unknown enum values and invalid prefixes', () => {
      const corrupt = {
        source: 'unknown-source',
        provider: 'datadog',
        useHttps: true,
        pathPrefix: 'invalid-prefix-no-slash',
        refreshSeconds: 999,
        hiddenCategories: ['cpu', 'invalid-cat', 'cpu'],
        filterEmptyContainers: true
      };
      const cleaned = sanitizeStoredConfig(corrupt);
      expect(cleaned.source).toBe('auto');
      expect(cleaned.provider).toBe('auto');
      expect(cleaned.useHttps).toBe(true);
      expect(cleaned.pathPrefix).toBe('');
      expect(cleaned.refreshSeconds).toBe(15);
      expect(cleaned.hiddenCategories).toEqual(['cpu']);
      expect(cleaned.filterEmptyContainers).toBe(true);
    });

    it('handles invalid JSON in localStorage gracefully', () => {
      localStorage.setItem(METRICS_CONFIG_STORAGE_KEY, '{invalid json');
      expect(readStoredConfigs()).toEqual({});
    });

    it('handles localStorage throwing on getItem', () => {
      const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('SecurityError: The operation is insecure.');
      });
      expect(readStoredConfigs()).toEqual({});
      getItemSpy.mockRestore();
    });

    it('handles localStorage throwing on setItem', () => {
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
      // Does not throw
      expect(() => saveStoredConfigs({ c1: DEFAULT_KUBE_METRICS_CONFIG })).not.toThrow();
      setItemSpy.mockRestore();
    });
  });

  describe('reset and forget', () => {
    it('reset(clusterId) restores default configuration for cluster', () => {
      const { set, reset, get } = useKubeMetricsConfigStore.getState();
      set('c-1', { source: 'prometheus', refreshSeconds: 60 });
      expect(get('c-1').source).toBe('prometheus');

      reset('c-1');
      expect(get('c-1')).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
      expect(readStoredConfigs()['c-1']).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
    });

    it('forget(clusterId) completely removes configuration from store and localStorage', () => {
      const { set, forget, get } = useKubeMetricsConfigStore.getState();
      set('c-1', { source: 'prometheus', useHttps: true });
      expect(get('c-1').source).toBe('prometheus');

      forget('c-1');
      expect(get('c-1')).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
      expect(useKubeMetricsConfigStore.getState().byCluster['c-1']).toBeUndefined();
      expect(readStoredConfigs()['c-1']).toBeUndefined();
    });
  });

  describe('useKubeMetricsConfig hook', () => {
    it('returns config in StrictMode without double-mount issues', () => {
      useKubeMetricsConfigStore.getState().set('cluster-strict', { source: 'prometheus' });

      const { result } = renderHook(() => useKubeMetricsConfig('cluster-strict'), {
        wrapper: StrictMode
      });

      expect(result.current.source).toBe('prometheus');
    });

    it('returns defaults for empty clusterId', () => {
      const { result } = renderHook(() => useKubeMetricsConfig(''), {
        wrapper: StrictMode
      });
      expect(result.current).toEqual(DEFAULT_KUBE_METRICS_CONFIG);
    });
  });
});
