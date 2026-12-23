import { KubeGrid, type KubeGridColumn } from '../KubeGrid';
import type { KubeLinkTarget } from '@ext/kubernetes/renderer/columns';

export interface OverviewWarningsProps {
  clusterId: string;
  feed?: Array<{
    row: Record<string, unknown>;
    link?: KubeLinkTarget;
  }>;
  error?: string;
}

const WARNING_COLUMNS: KubeGridColumn[] = [
  { name: 'Object', kind: 'link' },
  { name: 'Reason', kind: 'text' },
  { name: 'Message', kind: 'text' },
  { name: 'Count', kind: 'number', width: 60 },
  { name: 'Age', kind: 'age' }
];

export function OverviewWarnings({ clusterId, feed = [], error }: OverviewWarningsProps) {
  const rows = feed.map(item => item.row);
  const links = feed.map(item => ({ Object: item.link }));

  return (
    <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-text-primary text-xs font-semibold">Warnings feed</span>
        <span className="text-text-muted text-[10.5px]">
          {error ? 'Not allowed' : `${feed.length} warning${feed.length === 1 ? '' : 's'}`}
        </span>
      </div>
      {error ? (
        <div className="text-warning p-4 text-center text-xs italic">
          Not allowed to read events in this cluster.
        </div>
      ) : (
        <KubeGrid
          clusterId={clusterId}
          columns={WARNING_COLUMNS}
          rows={rows}
          links={links}
          emptyText="No warning events recorded."
          maxRows={8}
        />
      )}
    </div>
  );
}
