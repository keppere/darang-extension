import { lazy } from 'react';
import { Gauge } from 'lucide-react';
import type { SettingsPageDef } from '@host/renderer/settingsPages';

/** Settings → Kubernetes → Metrics. */
export const kubeMetricsSettingsPage: SettingsPageDef<'kube-metrics'> = {
  id: 'kube-metrics',
  title: 'Metrics',
  group: 'Kubernetes',
  icon: Gauge,
  intro:
    "Where a cluster's charts take their numbers from: Prometheus, the cluster's metrics-server, or nothing. The settings are kept per cluster, on this device.",
  terms: [
    'prometheus',
    'metrics-server',
    'metrics server',
    'kubernetes',
    'cluster',
    'charts',
    'cpu',
    'memory',
    'network',
    'filesystem',
    'refresh',
    'provider',
    'proxy',
    'path prefix'
  ],
  content: {
    kind: 'component',
    Component: lazy(() =>
      import('./components/metrics/KubeMetricsPage').then(m => ({ default: m.KubeMetricsPage }))
    )
  }
};
