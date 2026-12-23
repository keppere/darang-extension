import { KubeGrid, type KubeGridColumn } from '../KubeGrid';
import type { KubeLinkTarget } from '@ext/kubernetes/renderer/columns';

export interface OverviewTopConsumersProps {
  clusterId: string;
  topConsumers?: {
    podsByCpu: Array<{ row: Record<string, unknown>; links: Record<string, KubeLinkTarget> }>;
    podsByMemory: Array<{ row: Record<string, unknown>; links: Record<string, KubeLinkTarget> }>;
    namespacesByCpu: Array<{ row: Record<string, unknown>; links: Record<string, KubeLinkTarget> }>;
  };
}

const POD_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link', width: 220 },
  { name: 'Namespace', kind: 'link', width: 130 },
  { name: 'CPU', kind: 'text', width: 80 },
  { name: 'Memory', kind: 'text', width: 90 }
];

const NS_COLUMNS: KubeGridColumn[] = [
  { name: 'Namespace', kind: 'link', width: 220 },
  { name: 'CPU', kind: 'text', width: 120 },
  { name: 'Pods', kind: 'number', width: 100 }
];

export function OverviewTopConsumers({ clusterId, topConsumers }: OverviewTopConsumersProps) {
  const podsCpu = topConsumers?.podsByCpu ?? [];
  const podsMem = topConsumers?.podsByMemory ?? [];
  const nsCpu = topConsumers?.namespacesByCpu ?? [];

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
          <span className="text-text-primary mb-2 text-xs font-semibold">Top Pods by CPU</span>
          <KubeGrid
            clusterId={clusterId}
            columns={POD_COLUMNS}
            rows={podsCpu.map(p => p.row)}
            links={podsCpu.map(p => p.links)}
            emptyText="No metrics available"
            maxRows={5}
          />
        </div>

        <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
          <span className="text-text-primary mb-2 text-xs font-semibold">Top Pods by Memory</span>
          <KubeGrid
            clusterId={clusterId}
            columns={POD_COLUMNS}
            rows={podsMem.map(p => p.row)}
            links={podsMem.map(p => p.links)}
            emptyText="No metrics available"
            maxRows={5}
          />
        </div>
      </div>

      <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
        <span className="text-text-primary mb-2 text-xs font-semibold">Top Namespaces by CPU</span>
        <KubeGrid
          clusterId={clusterId}
          columns={NS_COLUMNS}
          rows={nsCpu.map(n => n.row)}
          links={nsCpu.map(n => n.links)}
          emptyText="No metrics available"
          maxRows={5}
        />
      </div>
    </div>
  );
}
