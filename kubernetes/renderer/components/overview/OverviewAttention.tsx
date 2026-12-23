import { KubeGrid, type KubeGridColumn } from '../KubeGrid';
import type { AttentionItem } from '@ext/kubernetes/renderer/overview';
import type { KubeLinkTarget } from '@ext/kubernetes/renderer/columns';
import type { GridTone } from '@host/renderer/grid';

export interface OverviewAttentionProps {
  clusterId: string;
  items?: AttentionItem[];
}

const ATTENTION_COLUMNS: KubeGridColumn[] = [
  { name: 'Object', kind: 'link' },
  { name: 'Kind', kind: 'text' },
  { name: 'Reason', kind: 'status' },
  { name: 'Detail', kind: 'text' }
];

export function OverviewAttention({ clusterId, items = [] }: OverviewAttentionProps) {
  const rows = items.map(item => ({
    Object: item.ref.name,
    Kind: item.kind,
    Reason: item.reason,
    Detail: item.detail ?? '—',
    _severity: item.severity
  }));

  const links = items.map(item => ({
    Object: {
      kind: item.kind,
      name: item.ref.name,
      ...(item.ref.namespace ? { namespace: item.ref.namespace } : {})
    } as KubeLinkTarget
  }));

  const statusTone = (_val: string, col: string): GridTone => {
    if (col === 'Reason') {
      return 'warning';
    }
    return 'neutral';
  };

  return (
    <div className="border-border bg-bg-surface flex flex-col rounded-lg border p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-text-primary text-xs font-semibold">Needs attention</span>
        <span className="text-text-muted text-[10.5px]">
          {items.length === 0
            ? 'All clear'
            : `${items.length} item${items.length === 1 ? '' : 's'}`}
        </span>
      </div>
      <KubeGrid
        clusterId={clusterId}
        columns={ATTENTION_COLUMNS}
        rows={rows}
        links={links}
        statusTone={statusTone}
        emptyText="Nothing needs attention in what this account can see."
        maxRows={8}
      />
    </div>
  );
}
