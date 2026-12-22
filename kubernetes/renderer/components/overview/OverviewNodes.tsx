import { KubeGrid, type KubeGridColumn } from '../KubeGrid';
import type { KubeLinkTarget } from '@ext/kubernetes/renderer/columns';

export interface OverviewNodesProps {
  clusterId: string;
  rows?: Array<Record<string, unknown>>;
  links?: Array<Record<string, KubeLinkTarget | undefined> | undefined>;
  error?: string;
}

const NODE_COLUMNS: KubeGridColumn[] = [
  { name: 'Name', kind: 'link' },
  { name: 'Status', kind: 'status' },
  { name: 'Roles', kind: 'text' },
  { name: 'CPU %', kind: 'text' },
  { name: 'Memory %', kind: 'text' },
  { name: 'Pods', kind: 'text' },
  { name: 'Version', kind: 'text' },
  { name: 'Age', kind: 'age' }
];

export function OverviewNodes({ clusterId, rows = [], links = [], error }: OverviewNodesProps) {
  return (
    <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-text-primary text-xs font-semibold">Nodes</span>
        <span className="text-text-muted text-[10.5px]">
          {error ? 'Not allowed' : `${rows.length} node${rows.length === 1 ? '' : 's'}`}
        </span>
      </div>
      {error ? (
        <div className="text-warning p-4 text-center text-xs italic">
          Not allowed to list nodes in this cluster.
        </div>
      ) : (
        <KubeGrid
          clusterId={clusterId}
          columns={NODE_COLUMNS}
          rows={rows}
          links={links}
          emptyText="No nodes found"
          maxRows={10}
        />
      )}
    </div>
  );
}
