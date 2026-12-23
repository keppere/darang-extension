import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layers } from 'lucide-react';
import { Button, Tooltip } from '@host/renderer/ui';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import type { KubePromTarget } from '@ext/kubernetes/shared/types';
import type { KubeLinkTarget } from '../columns';
import { openKubeLink } from '../openKubeObject';
import { useKubeList } from '../useKubeList';
import { computePodRestarts, computePodStatus, formatAge } from '../columns/workloads.helpers';
import {
  applicationStatusTone,
  groupApplications,
  type ApplicationGroup,
  type WorkloadSummary
} from '../applications';
import { KubeGrid, type KubeGridColumn } from './KubeGrid';
import { KubeMetricsPanel } from './metrics/KubeMetricsPanel';
import { KubeTabHeader } from './KubeTabHeader';

const DEPLOYMENTS_KEY = { group: 'apps', version: 'v1', resource: 'deployments' };
const STATEFULSETS_KEY = { group: 'apps', version: 'v1', resource: 'statefulsets' };
const DAEMONSETS_KEY = { group: 'apps', version: 'v1', resource: 'daemonsets' };

const PODS_KEY = { group: '', version: 'v1', resource: 'pods' };
const SERVICES_KEY = { group: '', version: 'v1', resource: 'services' };
const INGRESSES_KEY = { group: 'networking.k8s.io', version: 'v1', resource: 'ingresses' };
const CONFIGMAPS_KEY = { group: '', version: 'v1', resource: 'configmaps' };
const SECRETS_KEY = { group: '', version: 'v1', resource: 'secrets' };
const SERVICEACCOUNTS_KEY = { group: '', version: 'v1', resource: 'serviceaccounts' };

const WORKLOAD_COLUMNS: KubeGridColumn[] = [
  { name: 'Kind', kind: 'text', width: 120 },
  { name: 'Name', kind: 'link', width: 220 },
  { name: 'Ready', kind: 'status', width: 90 },
  { name: 'Status', kind: 'status', width: 90 },
  { name: 'Age', kind: 'age', width: 90 }
];

const POD_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link', width: 220 },
  { name: 'Ready', kind: 'text', width: 90 },
  { name: 'Status', kind: 'status', width: 100 },
  { name: 'Restarts', kind: 'number', width: 90 },
  { name: 'Node', kind: 'link', width: 180 },
  { name: 'Age', kind: 'age', width: 90 }
];

const SERVICE_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link', width: 200 },
  { name: 'Type', kind: 'text', width: 120 },
  { name: 'Cluster IP', kind: 'text', width: 140 },
  { name: 'Ports', kind: 'text', width: 180 },
  { name: 'Age', kind: 'age', width: 90 }
];

const INGRESS_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link', width: 220 },
  { name: 'Hosts', kind: 'text', width: 240 },
  { name: 'Age', kind: 'age', width: 90 }
];

const CONFIGMAP_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link', width: 240 },
  { name: 'Keys', kind: 'text', width: 240 },
  { name: 'Age', kind: 'age', width: 90 }
];

const SECRET_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link', width: 240 },
  { name: 'Type', kind: 'text', width: 180 },
  { name: 'Age', kind: 'age', width: 90 }
];

const SERVICEACCOUNT_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link', width: 260 },
  { name: 'Age', kind: 'age', width: 90 }
];

function podContainerReady(pod: Record<string, unknown>): string {
  const spec = (pod.spec as Record<string, unknown> | undefined) || {};
  const status = (pod.status as Record<string, unknown> | undefined) || {};
  const containers = Array.isArray(spec.containers) ? spec.containers : [];
  const statuses = Array.isArray(status.containerStatuses)
    ? (status.containerStatuses as Array<Record<string, unknown>>)
    : [];

  const readyCount = statuses.filter(c => c?.ready === true).length;
  const totalCount = statuses.length > 0 ? statuses.length : containers.length;
  return `${readyCount}/${totalCount}`;
}

/**
 * One application's page (`tab.kubeToolArgs.application`).
 * Properties, Workloads table, and related resources matching the group's labelSelector.
 */
export function KubeApplicationTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const applicationArg = tab.kubeToolArgs?.application;

  const namespace = applicationArg?.namespace ?? '';
  const instance = applicationArg?.instance ?? tab.title;

  // Fallback: an old session without labelSelector degrades to instance label
  const labelSelector =
    applicationArg?.labelSelector ||
    (instance ? `app.kubernetes.io/instance=${instance}` : undefined);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // 1. Fetch workloads in this namespace to assemble group properties & Workloads table
  const deployments = useKubeList({
    clusterId,
    key: DEPLOYMENTS_KEY,
    namespace,
    withObjects: true,
    enabled: !!clusterId && !!namespace
  });

  const statefulsets = useKubeList({
    clusterId,
    key: STATEFULSETS_KEY,
    namespace,
    withObjects: true,
    enabled: !!clusterId && !!namespace
  });

  const daemonsets = useKubeList({
    clusterId,
    key: DAEMONSETS_KEY,
    namespace,
    withObjects: true,
    enabled: !!clusterId && !!namespace
  });

  // Group workloads to find this application
  const deploymentObjects = deployments.list?.objects;
  const statefulSetObjects = statefulsets.list?.objects;
  const daemonSetObjects = daemonsets.list?.objects;
  const rawWorkloads = useMemo(() => {
    const items: Array<Record<string, unknown>> = [];
    for (const obj of deploymentObjects ?? []) items.push({ kind: 'Deployment', ...obj });
    for (const obj of statefulSetObjects ?? []) items.push({ kind: 'StatefulSet', ...obj });
    for (const obj of daemonSetObjects ?? []) items.push({ kind: 'DaemonSet', ...obj });
    return items;
  }, [deploymentObjects, statefulSetObjects, daemonSetObjects]);

  const matchedApplication: ApplicationGroup | undefined = useMemo(() => {
    const apps = groupApplications(rawWorkloads);
    return (
      apps.find(a => a.namespace === namespace && a.instance === instance) ??
      apps.find(a => a.instance === instance)
    );
  }, [rawWorkloads, namespace, instance]);

  const effectiveSelector = matchedApplication?.labelSelector ?? labelSelector;

  // 2. Fetch related resources matching effectiveSelector in this namespace
  const podsList = useKubeList({
    clusterId,
    key: PODS_KEY,
    namespace,
    labelSelector: effectiveSelector,
    withObjects: true,
    enabled: !!clusterId && !!namespace && !!effectiveSelector
  });

  const servicesList = useKubeList({
    clusterId,
    key: SERVICES_KEY,
    namespace,
    labelSelector: effectiveSelector,
    withObjects: true,
    enabled: !!clusterId && !!namespace && !!effectiveSelector
  });

  const ingressesList = useKubeList({
    clusterId,
    key: INGRESSES_KEY,
    namespace,
    labelSelector: effectiveSelector,
    withObjects: true,
    enabled: !!clusterId && !!namespace && !!effectiveSelector
  });

  const configmapsList = useKubeList({
    clusterId,
    key: CONFIGMAPS_KEY,
    namespace,
    labelSelector: effectiveSelector,
    withObjects: true,
    enabled: !!clusterId && !!namespace && !!effectiveSelector
  });

  const secretsList = useKubeList({
    clusterId,
    key: SECRETS_KEY,
    namespace,
    labelSelector: effectiveSelector,
    withObjects: true,
    enabled: !!clusterId && !!namespace && !!effectiveSelector
  });

  const serviceaccountsList = useKubeList({
    clusterId,
    key: SERVICEACCOUNTS_KEY,
    namespace,
    labelSelector: effectiveSelector,
    withObjects: true,
    enabled: !!clusterId && !!namespace && !!effectiveSelector
  });

  const handleRefresh = useCallback(() => {
    deployments.refresh();
    statefulsets.refresh();
    daemonsets.refresh();
    podsList.refresh();
    servicesList.refresh();
    ingressesList.refresh();
    configmapsList.refresh();
    secretsList.refresh();
    serviceaccountsList.refresh();
  }, [
    deployments,
    statefulsets,
    daemonsets,
    podsList,
    servicesList,
    ingressesList,
    configmapsList,
    secretsList,
    serviceaccountsList
  ]);

  const isLoading =
    deployments.loading ||
    statefulsets.loading ||
    daemonsets.loading ||
    podsList.loading ||
    servicesList.loading ||
    ingressesList.loading ||
    configmapsList.loading ||
    secretsList.loading ||
    serviceaccountsList.loading;

  // Workloads table rows & links
  const workloadItems: WorkloadSummary[] = useMemo(() => {
    return matchedApplication?.items ?? [];
  }, [matchedApplication]);

  const workloadRows = useMemo(() => {
    return workloadItems.map(w => ({
      Kind: w.kind,
      Name: w.name,
      Ready: `${w.ready}/${w.wanted}`,
      Status: w.status,
      Age: w.creationTimestamp
    }));
  }, [workloadItems]);

  const workloadLinks = useMemo(() => {
    return workloadItems.map(w => ({
      Name: {
        kind: w.kind,
        name: w.name,
        namespace: w.namespace
      }
    }));
  }, [workloadItems]);

  const workloadRowKey = useCallback((row: Record<string, unknown>) => {
    return `${String(row.Kind)}/${String(row.Name)}`;
  }, []);

  // Pods table
  const podObjects = useMemo(
    () => (podsList.list?.objects as Array<Record<string, unknown>>) ?? [],
    [podsList.list?.objects]
  );
  const podRows = useMemo(() => {
    return podObjects.map(pod => {
      const metadata = (pod.metadata as Record<string, unknown> | undefined) || {};
      const spec = (pod.spec as Record<string, unknown> | undefined) || {};
      return {
        Name: String(metadata.name ?? ''),
        Ready: podContainerReady(pod),
        Status: computePodStatus(pod),
        Restarts: computePodRestarts(pod),
        Node: String(spec.nodeName ?? '—'),
        Age: String(metadata.creationTimestamp ?? '')
      };
    });
  }, [podObjects]);

  // The panel draws what these pods use; a query holds at most 500 names.
  const metricsTarget = useMemo<KubePromTarget | null>(() => {
    const pods = podRows.map(row => row.Name).filter(Boolean);
    return pods.length > 0 ? { kind: 'pods', namespace, pods: pods.slice(0, 500) } : null;
  }, [podRows, namespace]);

  const podLinks = useMemo(() => {
    return podObjects.map(pod => {
      const metadata = (pod.metadata as Record<string, unknown> | undefined) || {};
      const spec = (pod.spec as Record<string, unknown> | undefined) || {};
      const name = String(metadata.name ?? '');
      const node = typeof spec.nodeName === 'string' ? spec.nodeName : undefined;
      const links: Record<string, KubeLinkTarget | undefined> = {
        Name: { kind: 'Pod', name, namespace }
      };
      if (node) {
        links.Node = { kind: 'Node', name: node };
      }
      return links;
    });
  }, [podObjects, namespace]);

  const podRowKey = useCallback(
    (_row: Record<string, unknown>, index: number) => {
      const pod = podObjects[index];
      const uid = (pod?.metadata as Record<string, unknown> | undefined)?.uid;
      return String(uid ?? index);
    },
    [podObjects]
  );

  // Services table
  const serviceObjects = useMemo(
    () => (servicesList.list?.objects as Array<Record<string, unknown>>) ?? [],
    [servicesList.list?.objects]
  );
  const serviceRows = useMemo(() => {
    return serviceObjects.map(svc => {
      const metadata = (svc.metadata as Record<string, unknown> | undefined) || {};
      const spec = (svc.spec as Record<string, unknown> | undefined) || {};
      const ports = Array.isArray(spec.ports)
        ? (spec.ports as Array<{ port?: number; protocol?: string }>)
            .map(p => `${p.port ?? ''}/${p.protocol ?? 'TCP'}`)
            .join(', ')
        : '—';
      return {
        Name: String(metadata.name ?? ''),
        Type: String(spec.type ?? 'ClusterIP'),
        'Cluster IP': String(spec.clusterIP ?? '—'),
        Ports: ports || '—',
        Age: String(metadata.creationTimestamp ?? '')
      };
    });
  }, [serviceObjects]);

  const serviceLinks = useMemo(() => {
    return serviceObjects.map(svc => {
      const metadata = (svc.metadata as Record<string, unknown> | undefined) || {};
      return {
        Name: { kind: 'Service', name: String(metadata.name ?? ''), namespace }
      };
    });
  }, [serviceObjects, namespace]);

  const serviceRowKey = useCallback(
    (_row: Record<string, unknown>, index: number) => {
      const svc = serviceObjects[index];
      const uid = (svc?.metadata as Record<string, unknown> | undefined)?.uid;
      return String(uid ?? index);
    },
    [serviceObjects]
  );

  // Ingresses table
  const ingressObjects = useMemo(
    () => (ingressesList.list?.objects as Array<Record<string, unknown>>) ?? [],
    [ingressesList.list?.objects]
  );
  const ingressRows = useMemo(() => {
    return ingressObjects.map(ing => {
      const metadata = (ing.metadata as Record<string, unknown> | undefined) || {};
      const spec = (ing.spec as Record<string, unknown> | undefined) || {};
      const rules = Array.isArray(spec.rules)
        ? (spec.rules as Array<{ host?: string }>).map(r => r.host).filter(Boolean)
        : [];
      return {
        Name: String(metadata.name ?? ''),
        Hosts: rules.length > 0 ? rules.join(', ') : '—',
        Age: String(metadata.creationTimestamp ?? '')
      };
    });
  }, [ingressObjects]);

  const ingressLinks = useMemo(() => {
    return ingressObjects.map(ing => {
      const metadata = (ing.metadata as Record<string, unknown> | undefined) || {};
      return {
        Name: { kind: 'Ingress', name: String(metadata.name ?? ''), namespace }
      };
    });
  }, [ingressObjects, namespace]);

  const ingressRowKey = useCallback(
    (_row: Record<string, unknown>, index: number) => {
      const ing = ingressObjects[index];
      const uid = (ing?.metadata as Record<string, unknown> | undefined)?.uid;
      return String(uid ?? index);
    },
    [ingressObjects]
  );

  // ConfigMaps table
  const configmapObjects = useMemo(
    () => (configmapsList.list?.objects as Array<Record<string, unknown>>) ?? [],
    [configmapsList.list?.objects]
  );
  const configmapRows = useMemo(() => {
    return configmapObjects.map(cm => {
      const metadata = (cm.metadata as Record<string, unknown> | undefined) || {};
      const data = (cm.data as Record<string, unknown> | undefined) || {};
      const binaryData = (cm.binaryData as Record<string, unknown> | undefined) || {};
      const allKeys = [...Object.keys(data), ...Object.keys(binaryData)];
      return {
        Name: String(metadata.name ?? ''),
        Keys: allKeys.length > 0 ? allKeys.join(', ') : '—',
        Age: String(metadata.creationTimestamp ?? '')
      };
    });
  }, [configmapObjects]);

  const configmapLinks = useMemo(() => {
    return configmapObjects.map(cm => {
      const metadata = (cm.metadata as Record<string, unknown> | undefined) || {};
      return {
        Name: { kind: 'ConfigMap', name: String(metadata.name ?? ''), namespace }
      };
    });
  }, [configmapObjects, namespace]);

  const configmapRowKey = useCallback(
    (_row: Record<string, unknown>, index: number) => {
      const cm = configmapObjects[index];
      const uid = (cm?.metadata as Record<string, unknown> | undefined)?.uid;
      return String(uid ?? index);
    },
    [configmapObjects]
  );

  // Secrets table (names and types only)
  const secretObjects = useMemo(
    () => (secretsList.list?.objects as Array<Record<string, unknown>>) ?? [],
    [secretsList.list?.objects]
  );
  const secretRows = useMemo(() => {
    return secretObjects.map(sec => {
      const metadata = (sec.metadata as Record<string, unknown> | undefined) || {};
      return {
        Name: String(metadata.name ?? ''),
        Type: String(sec.type ?? 'Opaque'),
        Age: String(metadata.creationTimestamp ?? '')
      };
    });
  }, [secretObjects]);

  const secretLinks = useMemo(() => {
    return secretObjects.map(sec => {
      const metadata = (sec.metadata as Record<string, unknown> | undefined) || {};
      return {
        Name: { kind: 'Secret', name: String(metadata.name ?? ''), namespace }
      };
    });
  }, [secretObjects, namespace]);

  const secretRowKey = useCallback(
    (_row: Record<string, unknown>, index: number) => {
      const sec = secretObjects[index];
      const uid = (sec?.metadata as Record<string, unknown> | undefined)?.uid;
      return String(uid ?? index);
    },
    [secretObjects]
  );

  // ServiceAccounts table
  const serviceaccountObjects = useMemo(
    () => (serviceaccountsList.list?.objects as Array<Record<string, unknown>>) ?? [],
    [serviceaccountsList.list?.objects]
  );
  const serviceaccountRows = useMemo(() => {
    return serviceaccountObjects.map(sa => {
      const metadata = (sa.metadata as Record<string, unknown> | undefined) || {};
      return {
        Name: String(metadata.name ?? ''),
        Age: String(metadata.creationTimestamp ?? '')
      };
    });
  }, [serviceaccountObjects]);

  const serviceaccountLinks = useMemo(() => {
    return serviceaccountObjects.map(sa => {
      const metadata = (sa.metadata as Record<string, unknown> | undefined) || {};
      return {
        Name: { kind: 'ServiceAccount', name: String(metadata.name ?? ''), namespace }
      };
    });
  }, [serviceaccountObjects, namespace]);

  const serviceaccountRowKey = useCallback(
    (_row: Record<string, unknown>, index: number) => {
      const sa = serviceaccountObjects[index];
      const uid = (sa?.metadata as Record<string, unknown> | undefined)?.uid;
      return String(uid ?? index);
    },
    [serviceaccountObjects]
  );

  // Group properties
  const applicationName = matchedApplication?.application ?? instance;
  const managedBy = matchedApplication?.managedBy ?? '—';
  const version = matchedApplication?.version ?? '—';
  const status = matchedApplication?.status ?? 'Pending';
  const oldestAge = matchedApplication?.age ?? '';
  const matchedLabels = matchedApplication?.labels;
  const labelsList = useMemo(
    () => (matchedLabels ? Object.entries(matchedLabels) : []),
    [matchedLabels]
  );

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col overflow-y-auto">
      {/* Header bar */}
      <KubeTabHeader
        icon={<Layers size={15} className="text-text-muted" />}
        title={instance}
        monoTitle
        kindBadge="Application"
        secondaryInfo={[namespace, cluster?.name].filter(Boolean).join(' · ')}
        readOnly={cluster?.readOnly}
        actions={
          <Tooltip content="Refresh application and related resources">
            <Button size="sm" onClick={handleRefresh} loading={isLoading}>
              Refresh
            </Button>
          </Tooltip>
        }
      />

      <div className="flex flex-col gap-6 p-4">
        {/* Properties block */}
        <div className="border-border bg-bg-surface flex flex-col gap-3 rounded border p-4">
          <dl className="m-0 grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-xs">
            <div className="contents">
              <dt className="text-text-muted">Instance</dt>
              <dd className="text-text-primary font-mono font-medium">{instance}</dd>
            </div>
            <div className="contents">
              <dt className="text-text-muted">Application</dt>
              <dd className="text-text-primary">{applicationName}</dd>
            </div>
            <div className="contents">
              <dt className="text-text-muted">Namespace</dt>
              <dd className="m-0">
                <button
                  type="button"
                  className="text-accent font-inherit cursor-pointer border-0 bg-transparent p-0 text-left hover:underline"
                  onClick={() => openKubeLink(clusterId, { kind: 'Namespace', name: namespace })}
                >
                  {namespace}
                </button>
              </dd>
            </div>
            <div className="contents">
              <dt className="text-text-muted">Managed By</dt>
              <dd className="text-text-primary">{managedBy}</dd>
            </div>
            <div className="contents">
              <dt className="text-text-muted">Version</dt>
              <dd className="text-text-primary font-mono">{version}</dd>
            </div>
            <div className="contents">
              <dt className="text-text-muted">Status</dt>
              <dd className="m-0">
                <span
                  className={
                    status === 'Running'
                      ? 'text-success font-medium'
                      : status === 'Degraded' || status === 'Pending'
                        ? 'text-warning font-medium'
                        : 'text-text-muted font-medium'
                  }
                >
                  {status}
                </span>
              </dd>
            </div>
            <div className="contents">
              <dt className="text-text-muted">Age</dt>
              <dd className="text-text-primary">{oldestAge ? formatAge(oldestAge, now) : '—'}</dd>
            </div>
          </dl>

          {labelsList.length > 0 && (
            <div className="border-border border-t pt-2.5">
              <div className="text-text-muted mb-1.5 text-[10px] font-semibold tracking-wide uppercase">
                Labels
              </div>
              <div className="flex flex-wrap gap-1.5">
                {labelsList.map(([k, v]) => (
                  <span
                    key={k}
                    className="border-border bg-bg-elevated text-text-primary rounded border px-2 py-0.5 font-mono text-[10px] break-all"
                  >
                    <span className="text-text-muted">{k}=</span>
                    {v}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Workloads */}
        <div className="flex flex-col gap-1.5">
          <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
            Workloads ({workloadRows.length})
          </div>
          <KubeGrid
            clusterId={clusterId}
            namespace={namespace}
            columns={WORKLOAD_COLUMNS}
            rows={workloadRows}
            links={workloadLinks}
            rowKey={workloadRowKey}
            statusTone={applicationStatusTone}
            emptyText="No workloads found"
          />
        </div>

        {metricsTarget && <KubeMetricsPanel clusterId={clusterId} target={metricsTarget} />}

        {/* Pods */}
        {podRows.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
              Pods ({podRows.length})
            </div>
            <KubeGrid
              clusterId={clusterId}
              namespace={namespace}
              columns={POD_COLUMNS}
              rows={podRows}
              links={podLinks}
              rowKey={podRowKey}
              statusTone={applicationStatusTone}
              emptyText="No pods found"
            />
          </div>
        )}

        {/* Services */}
        {serviceRows.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
              Services ({serviceRows.length})
            </div>
            <KubeGrid
              clusterId={clusterId}
              namespace={namespace}
              columns={SERVICE_COLUMNS}
              rows={serviceRows}
              links={serviceLinks}
              rowKey={serviceRowKey}
              emptyText="No services found"
            />
          </div>
        )}

        {/* Ingresses */}
        {ingressRows.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
              Ingresses ({ingressRows.length})
            </div>
            <KubeGrid
              clusterId={clusterId}
              namespace={namespace}
              columns={INGRESS_COLUMNS}
              rows={ingressRows}
              links={ingressLinks}
              rowKey={ingressRowKey}
              emptyText="No ingresses found"
            />
          </div>
        )}

        {/* ConfigMaps */}
        {configmapRows.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
              ConfigMaps ({configmapRows.length})
            </div>
            <KubeGrid
              clusterId={clusterId}
              namespace={namespace}
              columns={CONFIGMAP_COLUMNS}
              rows={configmapRows}
              links={configmapLinks}
              rowKey={configmapRowKey}
              emptyText="No configmaps found"
            />
          </div>
        )}

        {/* Secrets (names and types only) */}
        {secretRows.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
              Secrets ({secretRows.length})
            </div>
            <KubeGrid
              clusterId={clusterId}
              namespace={namespace}
              columns={SECRET_COLUMNS}
              rows={secretRows}
              links={secretLinks}
              rowKey={secretRowKey}
              emptyText="No secrets found"
            />
          </div>
        )}

        {/* ServiceAccounts */}
        {serviceaccountRows.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
              ServiceAccounts ({serviceaccountRows.length})
            </div>
            <KubeGrid
              clusterId={clusterId}
              namespace={namespace}
              columns={SERVICEACCOUNT_COLUMNS}
              rows={serviceaccountRows}
              links={serviceaccountLinks}
              rowKey={serviceaccountRowKey}
              emptyText="No serviceaccounts found"
            />
          </div>
        )}

        {/* slot: events of its workloads mount here */}
      </div>
    </div>
  );
}
