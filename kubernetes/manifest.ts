import type { ExtensionManifest } from '@host/shared/extension';
import { KUBE_LOCAL_TABLES } from './shared/localTables';

export const manifest: ExtensionManifest = {
  id: 'kubernetes',
  label: 'Kubernetes clusters',
  description:
    'Kubernetes clusters from your kubeconfig: browse resources, read logs, open a terminal in a pod and tunnel to databases inside the cluster.',
  version: '1.1.0',
  // Keeps startup: provides DB tunnel provider, launcher kind hooks, reachability effect and tab restore at boot.
  activation: ['startup'],
  ipc: { prefixes: ['kube:'] },
  // One kube-worker per open cluster. Cluster shells run in the host's pty-worker (`@host/main/terminal`).
  workers: { 'kube-worker': 'main/kube.worker.ts' },
  connectionKinds: [
    {
      id: 'kubernetes',
      tunnelConfigKey: 'kubeTunnel',
      label: 'Kubernetes',
      blurb: 'Cluster & port-forward',
      family: 'remote',
      order: 20
    }
  ],
  settingsPages: [
    {
      id: 'kube-metrics',
      title: 'Metrics',
      group: 'Kubernetes',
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
      connectionKind: 'kubernetes',
      order: 20
    }
  ],
  localTables: KUBE_LOCAL_TABLES
};
