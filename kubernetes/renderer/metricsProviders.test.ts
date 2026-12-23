import { describe, expect, it } from 'vitest';
import {
  ALL_METRIC_CATEGORIES,
  DEFAULT_KUBE_METRICS_CONFIG,
  METRICS_SOURCE_OPTIONS,
  PROMETHEUS_PROVIDERS,
  validatePathPrefix
} from './metricsProviders';

describe('metricsProviders', () => {
  it('defines the known Prometheus providers with label, namespace, service and port', () => {
    expect(PROMETHEUS_PROVIDERS.map(p => p.id)).toEqual([
      'auto',
      'helm-14',
      'helm',
      'lens',
      'prometheus-operator',
      'stacklight'
    ]);
    const helm14 = PROMETHEUS_PROVIDERS.find(p => p.id === 'helm-14');
    expect(helm14).toEqual({
      id: 'helm-14',
      label: 'Helm 14.x',
      namespace: 'monitoring',
      service: 'prometheus-stack-kube-prom-prometheus',
      port: 9090
    });
  });

  it('defines metrics source options', () => {
    expect(METRICS_SOURCE_OPTIONS).toEqual([
      { value: 'auto', label: 'Automatic' },
      { value: 'prometheus', label: 'Prometheus' },
      { value: 'metrics-server', label: 'Kubernetes Metrics Server' },
      { value: 'none', label: 'No metrics' }
    ]);
  });

  it('defines all metric categories', () => {
    expect(ALL_METRIC_CATEGORIES).toEqual(['cpu', 'memory', 'network', 'filesystem']);
  });

  it('defines default metrics config', () => {
    expect(DEFAULT_KUBE_METRICS_CONFIG).toEqual({
      source: 'auto',
      provider: 'auto',
      useHttps: false,
      pathPrefix: '',
      refreshSeconds: 15,
      hiddenCategories: [],
      filterEmptyContainers: false
    });
  });

  describe('validatePathPrefix', () => {
    it('accepts empty string as no prefix', () => {
      expect(validatePathPrefix('')).toEqual({ ok: true, value: '' });
    });

    it('normalises whitespace and trailing slashes', () => {
      expect(validatePathPrefix('  /prometheus  ')).toEqual({ ok: true, value: '/prometheus' });
      expect(validatePathPrefix('/prometheus/')).toEqual({ ok: true, value: '/prometheus' });
      expect(validatePathPrefix('  /prometheus/sub///  ')).toEqual({
        ok: true,
        value: '/prometheus/sub'
      });
    });

    it("normalises bare slash '/' to empty string", () => {
      expect(validatePathPrefix('/')).toEqual({ ok: true, value: '' });
      expect(validatePathPrefix('   ///   ')).toEqual({ ok: true, value: '' });
    });

    it('accepts valid single- and multi-segment prefixes', () => {
      expect(validatePathPrefix('/prometheus')).toEqual({ ok: true, value: '/prometheus' });
      expect(validatePathPrefix('/api/v1/sub_path-1.0~test')).toEqual({
        ok: true,
        value: '/api/v1/sub_path-1.0~test'
      });
    });

    it('rejects prefixes not starting with /', () => {
      const res = validatePathPrefix('prometheus');
      expect(res.ok).toBe(false);
      expect(res.error).toBe('Starts with / and holds letters, digits and . _ ~ - only');
    });

    it('rejects path traversal (..) and double slashes in path', () => {
      expect(validatePathPrefix('/..').ok).toBe(false);
      expect(validatePathPrefix('/a/../b').ok).toBe(false);
      expect(validatePathPrefix('/a//b').ok).toBe(false);
    });

    it('rejects spaces inside the path or invalid special characters', () => {
      expect(validatePathPrefix('/prom eth').ok).toBe(false);
      expect(validatePathPrefix('/prom?query=1').ok).toBe(false);
      expect(validatePathPrefix('/prom#hash').ok).toBe(false);
      expect(validatePathPrefix('/prom@test').ok).toBe(false);
    });
  });
});
