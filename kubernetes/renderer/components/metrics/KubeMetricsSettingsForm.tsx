import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Input, Select } from '@host/renderer/ui';
import {
  useKubeMetricsConfig,
  useKubeMetricsConfigStore
} from '@ext/kubernetes/renderer/kubeMetricsConfig.store';
import {
  ALL_METRIC_CATEGORIES,
  METRICS_SOURCE_OPTIONS,
  PROMETHEUS_PROVIDERS,
  validatePathPrefix
} from '@ext/kubernetes/renderer/metricsProviders';
import type {
  KubeMetricCategory,
  KubeMetricsConfig,
  KubeMetricsSource,
  KubePromConnection,
  KubePromProvider,
  KubePromTestResult
} from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';

export interface KubeMetricsSettingsFormProps {
  clusterId: string;
  onTest: (config: KubePromConnection) => Promise<KubePromTestResult>;
  onRedetect: () => Promise<KubePromTestResult>;
}

const SOURCE_DESCRIPTIONS: Record<KubeMetricsSource, string> = {
  auto: 'Automatic = Prometheus when the cluster has one, else metrics-server',
  prometheus: 'Prometheus only',
  'metrics-server': 'Kubernetes metrics-server only',
  none: 'No metrics collected'
};

const REFRESH_OPTIONS = [
  { value: '5', label: 'Every 5 s' },
  { value: '15', label: '15 s (default)' },
  { value: '30', label: '30 s' },
  { value: '60', label: '1 minute' },
  { value: '0', label: 'Off' }
];

const CATEGORY_LABELS: Record<KubeMetricCategory, string> = {
  cpu: 'CPU',
  memory: 'Memory',
  network: 'Network',
  filesystem: 'Filesystem'
};

/**
 * One cluster's metrics settings: where its charts take their numbers from, and how. Every control writes straight to the
 * per-cluster store, so there is nothing to save. Drawn by the Settings window (Kubernetes → Metrics).
 */
export function KubeMetricsSettingsForm({
  clusterId,
  onTest,
  onRedetect
}: KubeMetricsSettingsFormProps) {
  const config = useKubeMetricsConfig(clusterId);
  const [testing, setTesting] = useState(false);
  const [redetecting, setRedetecting] = useState(false);
  const [testResult, setTestResult] = useState<KubePromTestResult | null>(null);
  const [displayPrefix, setDisplayPrefix] = useState(config.pathPrefix);
  const [prefixError, setPrefixError] = useState<string | undefined>();

  const testCounter = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The store's prefix changed (a reset, another cluster): the field shows it, and a stale complaint goes.
  const [shownPrefix, setShownPrefix] = useState(config.pathPrefix);
  if (shownPrefix !== config.pathPrefix) {
    setShownPrefix(config.pathPrefix);
    setDisplayPrefix(config.pathPrefix);
    if (validatePathPrefix(config.pathPrefix).ok) setPrefixError(undefined);
  }

  const patch = (changes: Partial<KubeMetricsConfig>) => {
    useKubeMetricsConfigStore.getState().set(clusterId, changes);
  };

  const handleProviderChange = (provider: KubePromProvider) => {
    setTesting(false);
    setRedetecting(false);
    setTestResult(null);
    testCounter.current++;
    patch({ provider });
  };

  const handleHttpsChange = (useHttps: boolean) => {
    setTesting(false);
    setRedetecting(false);
    setTestResult(null);
    testCounter.current++;
    patch({ useHttps });
  };

  const handlePrefixChange = (raw: string) => {
    setDisplayPrefix(raw);
    setTesting(false);
    setRedetecting(false);
    setTestResult(null);
    testCounter.current++;
    const res = validatePathPrefix(raw);
    if (res.ok) {
      setPrefixError(undefined);
      patch({ pathPrefix: res.value });
    } else {
      setPrefixError(res.error || 'Starts with / and holds letters, digits and . _ ~ - only');
    }
  };

  const handlePrefixBlur = () => {
    const res = validatePathPrefix(displayPrefix);
    if (res.ok) {
      setDisplayPrefix(res.value);
    }
  };

  const handleReset = () => {
    setTesting(false);
    setRedetecting(false);
    useKubeMetricsConfigStore.getState().reset(clusterId);
    setTestResult(null);
    testCounter.current++;
    setPrefixError(undefined);
    setDisplayPrefix('');
  };

  const handleTest = async () => {
    const runId = ++testCounter.current;
    setTesting(true);
    try {
      const res = await onTest({
        provider: config.provider,
        useHttps: config.useHttps,
        pathPrefix: config.pathPrefix,
        filterEmptyContainers: config.filterEmptyContainers
      });
      if (!mounted.current || runId !== testCounter.current) return;
      setTestResult(res);
    } catch (err) {
      if (!mounted.current || runId !== testCounter.current) return;
      setTestResult({ ok: false, error: errorMessage(err) });
    } finally {
      if (mounted.current && runId === testCounter.current) {
        setTesting(false);
      }
    }
  };

  const handleRedetect = async () => {
    const runId = ++testCounter.current;
    setRedetecting(true);
    try {
      const res = await onRedetect();
      if (!mounted.current || runId !== testCounter.current) return;
      setTestResult(res);
    } catch (err) {
      if (!mounted.current || runId !== testCounter.current) return;
      setTestResult({ ok: false, error: errorMessage(err) });
    } finally {
      if (mounted.current && runId === testCounter.current) {
        setRedetecting(false);
      }
    }
  };

  const usesPrometheus = config.source === 'auto' || config.source === 'prometheus';

  return (
    <div className="flex flex-col gap-4 py-4">
      {/* ── Section: Source ── */}
      <div className="flex flex-col gap-1.5">
        <span className="text-text-muted text-[10px] font-bold tracking-wider uppercase">
          Source
        </span>
        <Select
          size="sm"
          aria-label="Metrics source"
          value={config.source}
          options={METRICS_SOURCE_OPTIONS}
          onChange={e => patch({ source: e.target.value as KubeMetricsSource })}
        />
        <span className="text-text-muted text-xs leading-snug">
          {SOURCE_DESCRIPTIONS[config.source]}
        </span>
      </div>

      {/* ── Section: Refresh ── */}
      <div className="flex flex-col gap-1.5">
        <span className="text-text-muted text-[10px] font-bold tracking-wider uppercase">
          Refresh
        </span>
        <Select
          size="sm"
          aria-label="Refresh interval"
          value={String(config.refreshSeconds)}
          options={REFRESH_OPTIONS}
          onChange={e => patch({ refreshSeconds: Number(e.target.value) })}
        />
      </div>

      {/* ── Section: Prometheus ── */}
      {usesPrometheus && (
        <div className="border-border flex flex-col gap-3 border-t pt-3">
          <span className="text-text-muted text-[10px] font-bold tracking-wider uppercase">
            Prometheus
          </span>

          <div className="flex flex-col gap-1">
            <span className="text-text-secondary text-xs">Provider</span>
            <Select
              size="sm"
              aria-label="Prometheus provider"
              value={config.provider}
              options={PROMETHEUS_PROVIDERS.map(p => ({ value: p.id, label: p.label }))}
              onChange={e => handleProviderChange(e.target.value as KubePromProvider)}
            />
          </div>

          <div className="flex flex-col gap-0.5">
            <Checkbox
              label="Filter empty containers"
              checked={config.filterEmptyContainers}
              onChange={e => patch({ filterEmptyContainers: e.target.checked })}
            />
            <span className="text-text-muted pl-6 text-xs">
              Filter empty containers from queries; try this if figures are doubled.
            </span>
          </div>

          <Checkbox
            label="Use HTTPS"
            checked={config.useHttps}
            onChange={e => handleHttpsChange(e.target.checked)}
          />

          <Input
            size="sm"
            label="Path prefix"
            placeholder="/prometheus"
            value={displayPrefix}
            error={prefixError}
            onChange={e => handlePrefixChange(e.target.value)}
            onBlur={handlePrefixBlur}
          />

          <div className="flex items-center gap-2 pt-1">
            <Button
              variant="secondary"
              size="sm"
              loading={testing}
              disabled={testing || redetecting}
              onClick={handleTest}
            >
              Test connection
            </Button>

            {config.provider === 'auto' && (
              <Button
                variant="secondary"
                size="sm"
                loading={redetecting}
                disabled={testing || redetecting}
                onClick={handleRedetect}
              >
                Re-detect
              </Button>
            )}
          </div>

          {testResult && (
            <div
              role="status"
              className={`text-xs ${testResult.ok ? 'text-success' : 'text-error'}`}
            >
              {testResult.ok
                ? `Connected in ${testResult.latencyMs ?? 0} ms${testResult.source ? `: ${testResult.source}` : ''}`
                : testResult.error || 'Connection failed'}
            </div>
          )}
        </div>
      )}

      {/* ── Section: Hide from the charts ── */}
      <div className="border-border flex flex-col gap-2 border-t pt-3">
        <span className="text-text-muted text-[10px] font-bold tracking-wider uppercase">
          Hide from the charts
        </span>

        <div className="grid grid-cols-2 gap-2">
          {ALL_METRIC_CATEGORIES.map(category => {
            const isHidden = config.hiddenCategories.includes(category);
            const isCpuOnlyVisible =
              category === 'cpu' &&
              !isHidden &&
              ALL_METRIC_CATEGORIES.every(c => c === 'cpu' || config.hiddenCategories.includes(c));

            return (
              <Checkbox
                key={category}
                label={CATEGORY_LABELS[category]}
                checked={isHidden}
                disabled={isCpuOnlyVisible}
                onChange={e => {
                  const checked = e.target.checked;
                  const next = checked
                    ? [...config.hiddenCategories, category]
                    : config.hiddenCategories.filter(c => c !== category);
                  patch({ hiddenCategories: next });
                }}
              />
            );
          })}
        </div>
      </div>

      <div className="border-border flex items-center border-t pt-3">
        <Button variant="ghost" size="sm" onClick={handleReset}>
          Reset to defaults
        </Button>
      </div>
    </div>
  );
}
