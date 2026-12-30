import { useEffect, useState, type ReactNode } from 'react';
import { Cable, Gauge, Layers, ListTree, Package } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { KubeKindIcon } from '../kubeIcons';
import { KUBE_PAGE_TITLES, kubeTreeLabel, type KubeNode, type KubePageId } from '../kubeTree';
import { openKubeKind, openKubeObject } from '../openKubeObject';
import { openKubePage } from '../openKubePage';
import { openKubeApplication } from '../openKubeTool';
import { KUBE_GROUP_LABELS, kubeResourceLabel } from '@ext/kubernetes/shared/kubeResources';
import type { KubeCell, KubeTableResult } from '@ext/kubernetes/shared/types';

const PAGE_ABOUT: Record<KubePageId, { icon: ReactNode; text: string; action: string }> = {
  overview: {
    icon: <Gauge size={16} />,
    text: 'Cluster health, capacity gauges, workload summary, top consumers and warnings feed from live cluster data.',
    action: 'Open overview'
  },
  applications: {
    icon: <Layers size={16} />,
    text: 'Workloads grouped by application labels and Helm releases into unified application views across namespaces.',
    action: 'Open applications'
  },
  helm: {
    icon: <Package size={16} />,
    text: 'The Helm releases installed in this cluster, read from their release Secrets: values, manifest, history and rollback.',
    action: 'Open Helm'
  },
  forwards: {
    icon: <Cable size={16} />,
    text: 'Local ports forwarded to a Service or a pod of this cluster, started and stopped here.',
    action: 'Open port forwarding'
  }
};

const text = (cell: KubeCell) => (cell === null ? '' : String(cell));

/** What the tree's selected row is, without opening a tab: its kind, or the columns the list printed for it. */
export function KubeDetailPane({ clusterId, node }: { clusterId: string; node: KubeNode }) {
  if (node.type === 'page') {
    const about = PAGE_ABOUT[node.page];
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <span className="text-text-muted mt-0.5">{about.icon}</span>
          <div className="min-w-0">
            <div className="text-text-primary truncate text-sm font-semibold">
              {KUBE_PAGE_TITLES[node.page]}
            </div>
            <div className="text-text-muted truncate text-[10.5px]">Cluster page</div>
          </div>
        </div>
        <p className="text-text-muted m-0 text-xs leading-relaxed">{about.text}</p>
        <Button
          size="sm"
          variant="primary"
          className="self-start"
          onClick={() => openKubePage(clusterId, node.page)}
        >
          {about.action}
        </Button>
      </div>
    );
  }
  if (node.type === 'application') {
    const { app } = node;
    const facts: Array<[string, string]> = [
      ['Namespace', app.namespace],
      ['Status', app.status],
      ['Ready', app.ready],
      ['Workloads', app.workloads],
      ['Version', app.version],
      ['Managed by', app.managedBy]
    ];
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <span className="text-text-muted mt-0.5">
            <Layers size={16} />
          </span>
          <div className="min-w-0">
            <div className="text-text-primary truncate text-sm font-semibold">{app.instance}</div>
            <div className="text-text-muted truncate text-[10.5px]">Application</div>
          </div>
        </div>
        <dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-xs">
          {facts
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-text-muted">{label}</dt>
                <dd className="m-0">{value}</dd>
              </div>
            ))}
        </dl>
        <Button
          size="sm"
          variant="primary"
          className="self-start"
          onClick={() => openKubeApplication(clusterId, app)}
        >
          Open application
        </Button>
      </div>
    );
  }

  if (node.type === 'group') {
    return (
      <div className="flex flex-col gap-2">
        <div className="text-text-primary text-sm font-semibold">
          {KUBE_GROUP_LABELS[node.group]}
        </div>
        <div className="text-text-muted text-xs">
          {node.kinds.length} kind{node.kinds.length === 1 ? '' : 's'}:{' '}
          {node.kinds.map(kubeTreeLabel).join(', ')}
        </div>
      </div>
    );
  }

  if (node.type === 'kind') {
    const { info } = node;
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <span className="text-text-muted mt-0.5">
            <KubeKindIcon kind={info.kind} group={info.group} size={16} />
          </span>
          <div className="min-w-0">
            <div className="text-text-primary truncate text-sm font-semibold">
              {kubeTreeLabel(info)}
            </div>
            <div className="text-text-muted truncate text-[10.5px]">
              {info.kind} · {info.namespaced ? 'namespaced' : 'cluster-wide'}
            </div>
          </div>
        </div>
        <dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-text-muted">API</dt>
          <dd className="m-0 font-mono">
            {kubeResourceLabel(info)} ({info.group ? `${info.group}/` : ''}
            {info.version})
          </dd>
          {info.shortNames.length > 0 && (
            <>
              <dt className="text-text-muted">Short names</dt>
              <dd className="m-0 font-mono">{info.shortNames.join(', ')}</dd>
            </>
          )}
          <dt className="text-text-muted">API verbs</dt>
          <dd className="m-0">{info.verbs.join(', ')}</dd>
        </dl>
        <Button
          size="sm"
          variant="primary"
          className="self-start"
          icon={<ListTree size={14} />}
          onClick={() => openKubeKind(clusterId, info)}
        >
          Open list
        </Button>
      </div>
    );
  }

  return <ObjectDetail clusterId={clusterId} node={node} />;
}

function ObjectDetail({
  clusterId,
  node
}: {
  clusterId: string;
  node: Extract<KubeNode, { type: 'object' }>;
}) {
  const { info, ref, cells, columns } = node;
  // What was read is kept with who it was read for, so another object never shows the previous one's events.
  const [read, setRead] = useState<{
    clusterId: string;
    ref: typeof ref;
    table: KubeTableResult;
  } | null>(null);
  const events = read?.clusterId === clusterId && read.ref === ref ? read.table : null;

  useEffect(() => {
    let current = true;
    void kubeApi
      .events({ id: clusterId, ref })
      .then(table => current && setRead({ clusterId, ref, table }))
      .catch(() => current && setRead(null));
    return () => {
      current = false;
    };
  }, [clusterId, ref]);

  const shown = columns
    .map((column, index) => ({ column, value: cells[index] }))
    .filter(
      ({ column, value }) =>
        column.priority === 0 && column.name !== 'Name' && value !== null && value !== ''
    );
  const reasonAt = events?.columns.findIndex(c => c.name === 'Reason') ?? -1;
  const messageAt = events?.columns.findIndex(c => c.name === 'Message') ?? -1;
  const typeAt = events?.columns.findIndex(c => c.name === 'Type') ?? -1;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2">
        <span className="text-text-muted mt-0.5">
          <KubeKindIcon kind={info.kind} group={info.group} size={16} />
        </span>
        <div className="min-w-0">
          <div className="text-text-primary truncate text-sm font-semibold">{ref.name}</div>
          <div className="text-text-muted truncate text-[10.5px]">
            {info.kind}
            {ref.namespace ? ` · ${ref.namespace}` : ''}
          </div>
        </div>
      </div>

      {shown.length > 0 && (
        <dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-xs">
          {shown.map(({ column, value }) => (
            <div key={column.name} className="contents">
              <dt className="text-text-muted">{column.name}</dt>
              <dd className="m-0 break-words">{text(value)}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="flex gap-2">
        <Button size="sm" variant="primary" onClick={() => openKubeObject(clusterId, ref)}>
          Open
        </Button>
        <Button size="sm" onClick={() => openKubeObject(clusterId, ref, 'yaml')}>
          YAML
        </Button>
      </div>

      {events && events.rows.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="text-text-muted text-[10px] tracking-wide uppercase">Recent events</div>
          {events.rows.slice(-4).map((row, index) => (
            <div key={index} className="text-xs">
              <span
                className={
                  typeAt >= 0 && row[typeAt] === 'Warning' ? 'text-warning' : 'text-text-secondary'
                }
              >
                {reasonAt >= 0 ? text(row[reasonAt]) : ''}
              </span>{' '}
              <span className="text-text-muted">{messageAt >= 0 ? text(row[messageAt]) : ''}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
