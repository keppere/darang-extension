import { useState } from 'react';
import { Select } from '@host/renderer/ui';
import { kubeApi } from '@ext/kubernetes/renderer/kube.api';
import { useKubeStore } from '@ext/kubernetes/renderer/kube.store';
import { KubeClusterIcon } from '@ext/kubernetes/renderer/kubeIcons';
import { useKubeMetricsConfigStore } from '@ext/kubernetes/renderer/kubeMetricsConfig.store';
import { useMetricsSettingsTarget } from '@ext/kubernetes/renderer/metricsSettingsTarget.store';
import { KubeMetricsSettingsForm } from './KubeMetricsSettingsForm';
import type { KubePromConnection, KubePromTestResult } from '@ext/kubernetes/shared/types';

/**
 * Settings → Kubernetes → Metrics. The settings are per cluster, so the page starts on a cluster: the one whose chart's gear opened
 * Settings, else the first saved one.
 */
export function KubeMetricsPage() {
  const clusters = useKubeStore(s => s.clusters);
  const asked = useMetricsSettingsTarget(s => s.clusterId);
  const [chosen, setChosen] = useState<string | undefined>(asked);

  // Settings opened again from another cluster's chart: follow it.
  const [followed, setFollowed] = useState(asked);
  if (followed !== asked) {
    setFollowed(asked);
    if (asked) setChosen(asked);
  }

  if (clusters.length === 0) {
    return (
      <p className="text-text-muted py-10 text-center text-sm">
        Save a Kubernetes cluster first: its metrics settings appear here.
      </p>
    );
  }

  const clusterId = clusters.some(c => c.id === chosen) ? chosen! : clusters[0].id;

  const test = (connection: KubePromConnection): Promise<KubePromTestResult> =>
    kubeApi.promTest({ id: clusterId, ...connection });

  return (
    <div className="mt-5">
      <div className="flex max-w-[420px] flex-col gap-1.5">
        <span className="text-text-muted flex items-center gap-1.5 text-[10px] font-bold tracking-wider uppercase">
          <KubeClusterIcon size={12} /> Cluster
        </span>
        <Select
          size="sm"
          aria-label="Cluster"
          value={clusterId}
          options={clusters.map(c => ({ value: c.id, label: c.name }))}
          onChange={e => setChosen(e.target.value)}
        />
      </div>
      {/* One form per cluster: switching clusters starts it afresh (no test result of another cluster). */}
      <KubeMetricsSettingsForm
        key={clusterId}
        clusterId={clusterId}
        onTest={test}
        onRedetect={() => {
          const config = useKubeMetricsConfigStore.getState().get(clusterId);
          return kubeApi.promTest({
            id: clusterId,
            provider: config.provider,
            useHttps: config.useHttps,
            pathPrefix: config.pathPrefix,
            filterEmptyContainers: config.filterEmptyContainers,
            redetect: true
          });
        }}
      />
    </div>
  );
}
