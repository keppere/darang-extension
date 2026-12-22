import { create } from 'zustand';
import { openHostSettings } from '@host/renderer/uiState';

interface MetricsSettingsTarget {
  /** The cluster the Metrics settings start on: the one whose chart's gear was clicked last. */
  clusterId: string | undefined;
}

export const useMetricsSettingsTarget = create<MetricsSettingsTarget>(() => ({
  clusterId: undefined
}));

/** Settings → Kubernetes → Metrics, on this cluster. */
export function openMetricsSettings(clusterId: string): void {
  useMetricsSettingsTarget.setState({ clusterId });
  openHostSettings('kube-metrics');
}
