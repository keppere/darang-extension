import { useEffect, useState } from 'react';
import type { KubeTunnelConfig } from '@shared/types/connection.types';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';
import { isLoopbackHost } from '@shared/utils/localConnection';
import { bestEffort } from '@shared/utils/async';
import { Input, SegmentedControl, Select } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import { Note, Row, type DbDraft, type SectionProps } from '@host/renderer/connectionDialog';
import type { TunnelSourceDef } from '@host/renderer/tunnelSources';
import { isInSelectedWorkspace } from '@host/renderer/workspaceScope';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import { useScopedKubeClustersKeeping } from '../scopedClusters';

const log = rootLog.child('kube-tunnel-source');

const EMPTY_KUBE_TUNNEL: KubeTunnelConfig = {
  clusterId: '',
  namespace: '',
  kind: 'service',
  name: '',
  port: ''
};

/** A cluster whose credentials are sealed under a key this device has not unlocked cannot open a tunnel. */
const usableClusters = (clusters: KubeClusterConfig[]) =>
  clusters.filter(c => !c.decryptionRequired);

interface KubeTunnelFieldsProps extends SectionProps<DbDraft> {
  kube: KubeTunnelConfig;
}

function KubeTunnelForm({ kube, draft, patch, errors }: KubeTunnelFieldsProps) {
  const clusters = usableClusters(useScopedKubeClustersKeeping(kube.clusterId));
  const clustersLoaded = useKubeStore(s => s.loaded);
  /** A synced connection can name a cluster that only exists on the device that made it. */
  const clusterMissing =
    !!kube.clusterId && clustersLoaded && !clusters.some(c => c.id === kube.clusterId);
  const [namespacesResult, setNamespacesResult] = useState<{
    clusterId: string;
    names: string[];
  } | null>(null);
  const namespaces =
    namespacesResult && namespacesResult.clusterId === kube.clusterId ? namespacesResult.names : [];

  // The cluster's namespaces, for suggestions. Best effort: a cluster that is not open yet just offers none.
  useEffect(() => {
    const clusterId = kube.clusterId;
    if (!clusterId) return;
    let live = true;
    void bestEffort(
      kubeApi
        .namespaces(clusterId)
        .then(names => live && setNamespacesResult({ clusterId, names })),
      'list cluster namespaces',
      log
    );
    return () => {
      live = false;
    };
  }, [kube.clusterId]);

  const patchKube = (change: Partial<KubeTunnelConfig>) => {
    const next = { ...kube, ...change };
    // The database's name, as the cluster knows it, is what TLS checks; start it from the Service's DNS name.
    const dns =
      next.kind === 'service' && next.name && next.namespace
        ? `${next.name}.${next.namespace}.svc`
        : undefined;
    const previousDns =
      kube.kind === 'service' && kube.name && kube.namespace
        ? `${kube.name}.${kube.namespace}.svc`
        : undefined;
    // A loopback host is only the form's starting value: through a cluster it names nothing.
    const followHost =
      dns && (!draft.host.trim() || draft.host === previousDns || isLoopbackHost(draft.host));
    patch({ kubeTunnel: next, ...(followHost ? { host: dns } : {}) });
  };

  return (
    <>
      <Select
        label="Cluster"
        value={clusterMissing ? '' : kube.clusterId}
        // The namespace and Service stay when the cluster was only missing on this device: the same name
        // in another cluster is the usual reason to pick one.
        onChange={e =>
          patchKube({ clusterId: e.target.value, ...(clusterMissing ? {} : { namespace: '' }) })
        }
        placeholder={
          clusters.length
            ? clusterMissing
              ? 'Choose a cluster on this device'
              : 'Choose a cluster'
            : 'No clusters saved yet'
        }
        error={errors.clusterId}
        options={clusters.map(c => ({ value: c.id, label: c.name }))}
      />
      {clusterMissing && (
        <Note tone="warning">
          The cluster this connection was made for is not saved on this device. Choose one of this
          device&apos;s clusters to reach the same Service through it; nothing changes until you
          save.
        </Note>
      )}
      <SegmentedControl
        label="Reach"
        value={kube.kind}
        onChange={v => patchKube({ kind: v as 'service' | 'pod' })}
        options={[
          { value: 'service', label: 'A Service (follows its ready pods)' },
          { value: 'pod', label: 'One pod' }
        ]}
      />
      <Row>
        <div className="flex-1">
          <Input
            label="Namespace"
            value={kube.namespace}
            onChange={e => patchKube({ namespace: e.target.value })}
            list="kube-tunnel-namespaces"
            className="font-mono text-xs"
            spellCheck={false}
            error={errors.namespace}
          />
          <datalist id="kube-tunnel-namespaces">
            {namespaces.map(n => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </div>
        <div className="flex-1">
          <Input
            label={kube.kind === 'service' ? 'Service' : 'Pod'}
            value={kube.name}
            onChange={e => patchKube({ name: e.target.value })}
            className="font-mono text-xs"
            spellCheck={false}
            error={errors.name}
          />
        </div>
        <div className="w-32">
          <Input
            label="Port"
            value={String(kube.port)}
            onChange={e => patchKube({ port: e.target.value })}
            placeholder="5432"
            className="font-mono text-xs"
            spellCheck={false}
            error={errors.port}
          />
        </div>
      </Row>
      <span className="field__hint">
        The port is the Service&apos;s (or the pod&apos;s) own, by number or by name. Darang
        forwards to a ready pod through the cluster&apos;s API: nothing is installed in the cluster,
        and nothing listens on this computer except a private socket.
      </span>
    </>
  );
}

function KubeTunnelFields(props: SectionProps<DbDraft>) {
  const kube = props.draft.kubeTunnel;
  return kube ? <KubeTunnelForm {...props} kube={kube} /> : null;
}

/** A database reached through a port-forward into a saved cluster. */
export const kubeTunnelSource: TunnelSourceDef = {
  configKey: 'kubeTunnel',
  optionLabel: 'Through a Kubernetes cluster',
  start: draft => ({
    kubeTunnel: {
      ...EMPTY_KUBE_TUNNEL,
      clusterId:
        usableClusters(useKubeStore.getState().clusters).find(
          c => c.id === draft.kubeTunnel?.clusterId || isInSelectedWorkspace(c.projects)
        )?.id ?? ''
    }
  }),
  Fields: KubeTunnelFields,
  summary: draft => {
    const tunnel = draft.kubeTunnel;
    const cluster = useKubeStore.getState().clusters.find(c => c.id === tunnel?.clusterId);
    if (!cluster) return 'choose cluster';
    return `${cluster.name}${tunnel?.name ? ` · ${tunnel.name}` : ''}`;
  }
};
