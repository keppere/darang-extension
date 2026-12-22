import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { AbcGrid } from '@host/renderer/grid';
import { Button, Input, Select } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { scopeOf, useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import type { FieldInfo } from '@shared/types/query.types';
import { displayOrder, type SortConfig } from '../listRows';
import { useKubeList } from '../useKubeList';
import { openKubeLink } from '../openKubeObject';
import { openKubeApplication } from '../openKubeTool';
import { applicationStatusTone, groupApplications, type ApplicationGroup } from '../applications';

const ALL_NAMESPACES = '\u0000all';
const NOOP = () => undefined;
const NO_PENDING: never[] = [];

const FIELDS: FieldInfo[] = [
  { name: 'Instance', type: 'VARCHAR', cellKind: 'link', nullable: false, isEditable: false },
  { name: 'Application', type: 'VARCHAR', nullable: true, isEditable: false },
  { name: 'Namespace', type: 'VARCHAR', cellKind: 'link', nullable: false, isEditable: false },
  { name: 'Managed By', type: 'VARCHAR', nullable: true, isEditable: false },
  { name: 'Version', type: 'VARCHAR', nullable: true, isEditable: false },
  { name: 'Workloads', type: 'VARCHAR', cellKind: 'link', nullable: true, isEditable: false },
  { name: 'Ready', type: 'VARCHAR', cellKind: 'status', nullable: false, isEditable: false },
  { name: 'Age', type: 'VARCHAR', cellKind: 'age', nullable: true, isEditable: false },
  { name: 'Status', type: 'VARCHAR', cellKind: 'status', nullable: false, isEditable: false }
];

const INITIAL_COLUMN_WIDTHS: Record<string, number> = {
  Instance: 180,
  Application: 160,
  Namespace: 140,
  'Managed By': 120,
  Version: 100,
  Workloads: 180,
  Ready: 90,
  Age: 90,
  Status: 90
};

const DEPLOYMENTS_KEY = { group: 'apps', version: 'v1', resource: 'deployments' };
const STATEFULSETS_KEY = { group: 'apps', version: 'v1', resource: 'statefulsets' };
const DAEMONSETS_KEY = { group: 'apps', version: 'v1', resource: 'daemonsets' };

function formatKindError(kind: string, err: string): string {
  if (
    err.includes('Forbidden') ||
    err.includes('403') ||
    err.toLowerCase().includes('not allowed') ||
    err.toLowerCase().includes('cannot list')
  ) {
    return `Not allowed to list ${kind}`;
  }
  return err;
}

/**
 * The cluster's Applications list.
 * Live full-height AbcGrid of workloads grouped into applications by app.kubernetes.io/* labels
 * and Helm annotations, with namespace filtering, text filtering and row selection.
 */
export function KubeApplicationsTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const scopes = useKubeStore(s => s.scope);
  const setScope = useKubeStore(s => s.setScope);

  const scope = scopeOf(cluster, scopes) || undefined;

  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<SortConfig>(null);
  const [hidden, setHidden] = useState<Set<string> | null>(null);

  // Load cluster namespaces
  useEffect(() => {
    if (clusterId) {
      void kubeApi
        .namespaces(clusterId)
        .then(setNamespaces)
        .catch(() => setNamespaces([]));
    }
  }, [clusterId]);

  // Three live useKubeList hooks, one per workload kind
  const deployments = useKubeList({
    clusterId,
    key: DEPLOYMENTS_KEY,
    namespace: scope,
    withObjects: true,
    enabled: !!clusterId
  });

  const statefulsets = useKubeList({
    clusterId,
    key: STATEFULSETS_KEY,
    namespace: scope,
    withObjects: true,
    enabled: !!clusterId
  });

  const daemonsets = useKubeList({
    clusterId,
    key: DAEMONSETS_KEY,
    namespace: scope,
    withObjects: true,
    enabled: !!clusterId
  });

  const loading = deployments.loading || statefulsets.loading || daemonsets.loading;
  const live = deployments.live && statefulsets.live && daemonsets.live;
  const retrying = deployments.retrying || statefulsets.retrying || daemonsets.retrying;

  const onRefresh = useCallback(() => {
    deployments.refresh();
    statefulsets.refresh();
    daemonsets.refresh();
  }, [deployments, statefulsets, daemonsets]);

  // Forbidden kinds notes
  const kindErrors = useMemo(() => {
    const errors: string[] = [];
    if (deployments.error) errors.push(formatKindError('Deployments', deployments.error));
    if (statefulsets.error) errors.push(formatKindError('StatefulSets', statefulsets.error));
    if (daemonsets.error) errors.push(formatKindError('DaemonSets', daemonsets.error));
    return errors;
  }, [deployments.error, statefulsets.error, daemonsets.error]);

  // Combine objects from the three lists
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

  const applications = useMemo(() => {
    return groupApplications(rawWorkloads);
  }, [rawWorkloads]);

  const rows = useMemo(() => {
    return applications.map(app => ({
      Instance: app.instance,
      Application: app.application,
      Namespace: app.namespace,
      'Managed By': app.managedBy,
      Version: app.version,
      Workloads: app.workloads,
      Ready: app.ready,
      Age: app.age,
      Status: app.status,
      _app: app
    }));
  }, [applications]);

  const gridData = useMemo(() => ({ fields: FIELDS, rows }), [rows]);
  const order = useMemo(() => displayOrder(gridData, filter, sort), [gridData, filter, sort]);
  const shownRows = useMemo(() => order.map(i => rows[i]), [rows, order]);

  const hiddenColumns = useMemo(() => hidden ?? new Set<string>(), [hidden]);
  const visibleFields = useMemo(
    () => FIELDS.filter(f => !hiddenColumns.has(f.name)),
    [hiddenColumns]
  );

  const rowKey = useCallback((row: Record<string, unknown>) => {
    const app = row._app as ApplicationGroup | undefined;
    return app?.key ?? `${String(row.Namespace)}/${String(row.Instance)}`;
  }, []);

  const onLinkClick = useCallback(
    (displayIndex: number, column: string) => {
      const rawIndex = order[displayIndex];
      const app = applications[rawIndex];
      if (!app) return;

      if (column === 'Instance') {
        openKubeApplication(clusterId, {
          namespace: app.namespace,
          instance: app.instance,
          labelSelector: app.labelSelector
        });
      } else if (column === 'Namespace') {
        openKubeLink(clusterId, { kind: 'Namespace', name: app.namespace });
      } else if (column === 'Workloads' && app.items.length === 1) {
        const single = app.items[0];
        openKubeLink(clusterId, {
          kind: single.kind,
          name: single.name,
          namespace: single.namespace
        });
      }
    },
    [order, applications, clusterId]
  );

  const linkable = useCallback(
    (displayIndex: number, column: string) => {
      if (column === 'Instance' || column === 'Namespace') return true;
      if (column === 'Workloads') {
        const rawIndex = order[displayIndex];
        return applications[rawIndex]?.items.length === 1;
      }
      return false;
    },
    [order, applications]
  );

  const namespaceOptions = useMemo(() => {
    const names = new Set(namespaces);
    if (scope) names.add(scope);
    return [
      { value: ALL_NAMESPACES, label: 'All namespaces' },
      ...[...names].sort().map(name => ({ value: name, label: name }))
    ];
  }, [namespaces, scope]);

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex h-(--header-height) shrink-0 items-center gap-2 border-b px-2">
        <div className="w-44 shrink-0">
          <Select
            size="sm"
            aria-label="Namespace"
            value={scope ?? ALL_NAMESPACES}
            onChange={e =>
              setScope(clusterId, e.target.value === ALL_NAMESPACES ? undefined : e.target.value)
            }
            options={namespaceOptions}
          />
        </div>

        <div className="w-60 min-w-0">
          <Input
            size="sm"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Filter applications…"
            aria-label="Filter applications"
            leftIcon={<Search size={12} />}
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <span
          className={`rounded border px-1.5 text-[10px] leading-4 ${
            live ? 'text-success border-success' : 'text-text-muted border-border'
          }`}
          title={
            live
              ? 'Changes arrive as they happen'
              : retrying
                ? 'Not following changes; trying to reconnect'
                : 'Not following changes'
          }
        >
          {live ? 'Live' : retrying ? 'Reconnecting' : 'Paused'}
        </span>

        <div className="ml-auto flex items-center gap-2">
          {cluster?.readOnly && (
            <span className="border-border text-text-muted rounded border px-1.5 text-[10px] leading-4">
              Read-only
            </span>
          )}
          <Button size="sm" onClick={onRefresh} loading={loading}>
            Refresh
          </Button>
        </div>
      </div>

      {kindErrors.map(err => (
        <div
          key={err}
          className="text-error bg-error-muted border-border-subtle border-b px-4 py-1.5 text-xs"
        >
          {err}
        </div>
      ))}

      <div className="relative min-h-0 flex-1">
        <AbcGrid
          fields={visibleFields}
          allFields={FIELDS}
          hiddenColumns={hiddenColumns}
          onToggleColumn={name =>
            setHidden(() => {
              const next = new Set(hiddenColumns);
              if (next.has(name)) next.delete(name);
              else next.add(name);
              return next;
            })
          }
          onShowAllColumns={() => setHidden(new Set())}
          onHideAllColumns={() => setHidden(new Set(FIELDS.slice(1).map(f => f.name)))}
          rows={shownRows}
          pendingEdits={NO_PENDING}
          pendingDeletes={NO_PENDING}
          pendingInserts={NO_PENDING}
          editabilityContext={null}
          onCellValueChanged={NOOP}
          onPendingInsertCellChange={NOOP}
          onCellContextMenu={NOOP}
          tableKey={`kube:${clusterId}:applications`}
          hasMore={false}
          isLoadingMore={false}
          onLoadMore={NOOP}
          sortConfig={sort ? { ...sort, type: 'local' } : null}
          onHeaderMenuClick={name =>
            setSort(s =>
              s?.column !== name
                ? { column: name, direction: 'ASC' }
                : s.direction === 'ASC'
                  ? { column: name, direction: 'DESC' }
                  : null
            )
          }
          onRowClick={NOOP}
          rowKey={rowKey}
          onLinkClick={onLinkClick}
          linkable={linkable}
          statusTone={applicationStatusTone}
          onRowHeaderDoubleClick={index => {
            const rawIndex = order[index];
            const app = applications[rawIndex];
            if (app) {
              openKubeApplication(clusterId, {
                namespace: app.namespace,
                instance: app.instance,
                labelSelector: app.labelSelector
              });
            }
          }}
          onRefresh={onRefresh}
          initialColumnWidths={INITIAL_COLUMN_WIDTHS}
        />
        {applications.length === 0 && !loading && kindErrors.length === 0 && (
          <div className="text-text-muted absolute inset-x-0 top-12 z-10 flex flex-col items-center gap-2 p-6 text-center text-xs">
            {scope ? `No applications in ${scope}.` : 'No applications found'}
            {scope && (
              <Button variant="secondary" size="sm" onClick={() => setScope(clusterId, undefined)}>
                Show all namespaces
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
