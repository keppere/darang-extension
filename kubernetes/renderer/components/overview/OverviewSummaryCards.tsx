import { Donut } from '../charts/Donut';
import type { DonutSlice } from '../charts/types';

export interface OverviewSummaryCardsProps {
  nodes?: { ready: number; total: number };
  pods?: {
    total: number;
    running: number;
    pending?: number;
    succeeded?: number;
    failed?: number;
    unknown?: number;
  };
  deployments?: { available: number; total: number };
  statefulsets?: { ready: number; total: number };
  daemonsets?: { ready: number; total: number };
  jobs?: { failed: number; total: number };
  persistentvolumeclaims?: { bound: number; total: number };
  namespaces?: number;
  warnings?: number;
  errors?: Record<string, string>;
  onOpenKind: (group: string, resource: string) => void;
}

function SimpleCard({
  label,
  value,
  note,
  error,
  onClick
}: {
  label: string;
  value: string;
  note?: string;
  error?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="border-border bg-bg-surface hover:bg-bg-hover flex cursor-pointer flex-col justify-between rounded-lg border p-3 text-left transition-colors select-none"
      onClick={onClick}
    >
      <span className="text-text-muted text-[11px] font-medium">{label}</span>
      <div className="my-1">
        {error ? (
          <span className="text-warning text-sm font-medium">Not allowed</span>
        ) : (
          <span className="text-text-primary font-mono text-xl font-semibold">{value}</span>
        )}
      </div>
      <span className="text-text-muted truncate text-[10.5px]">
        {error ? 'could not read' : (note ?? ' ')}
      </span>
    </button>
  );
}

export function OverviewSummaryCards({
  nodes,
  pods,
  deployments,
  statefulsets,
  daemonsets,
  jobs,
  persistentvolumeclaims,
  namespaces,
  warnings,
  errors = {},
  onOpenKind
}: OverviewSummaryCardsProps) {
  const podSlices: DonutSlice[] = [];
  if (pods) {
    if (pods.running > 0)
      podSlices.push({ name: 'Running', value: pods.running, color: 'var(--color-success)' });
    if ((pods.pending ?? 0) > 0)
      podSlices.push({ name: 'Pending', value: pods.pending!, color: 'var(--color-warning)' });
    if ((pods.succeeded ?? 0) > 0)
      podSlices.push({ name: 'Succeeded', value: pods.succeeded!, color: 'var(--color-accent)' });
    if ((pods.failed ?? 0) > 0)
      podSlices.push({ name: 'Failed', value: pods.failed!, color: 'var(--color-error)' });
    if ((pods.unknown ?? 0) > 0)
      podSlices.push({ name: 'Unknown', value: pods.unknown!, color: 'var(--color-text-muted)' });
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
      {/* 1. Nodes */}
      <SimpleCard
        label="Nodes"
        value={nodes ? `${nodes.ready}/${nodes.total}` : '—'}
        note={nodes ? `${nodes.ready} ready` : undefined}
        error={errors.nodes}
        onClick={() => onOpenKind('', 'nodes')}
      />

      {/* 2. Pods with Donut */}
      <button
        type="button"
        className="border-border bg-bg-surface hover:bg-bg-hover col-span-2 flex cursor-pointer flex-col justify-between rounded-lg border p-3 text-left transition-colors select-none sm:col-span-2 md:col-span-2"
        onClick={() => onOpenKind('', 'pods')}
      >
        <div className="flex items-center justify-between">
          <span className="text-text-muted text-[11px] font-medium">Pods by phase</span>
          <span className="text-text-primary font-mono text-xs font-semibold">
            {pods ? `${pods.total} total` : '—'}
          </span>
        </div>
        {errors.pods ? (
          <div className="text-warning my-auto text-sm font-medium">Not allowed</div>
        ) : pods && pods.total > 0 ? (
          <div className="my-1 flex items-center gap-3">
            <div className="size-20 shrink-0">
              <Donut
                slices={podSlices}
                height={80}
                centre={String(pods.total)}
                showLegend={false}
              />
            </div>
            <div className="grid flex-1 grid-cols-[repeat(auto-fit,minmax(88px,1fr))] gap-x-2 gap-y-0.5 text-[10.5px]">
              <div className="flex items-center gap-1.5 truncate">
                <span
                  className="inline-block size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: 'var(--color-success)' }}
                />
                <span className="text-text-muted">Running:</span>
                <span className="text-text-primary font-mono">{pods.running}</span>
              </div>
              <div className="flex items-center gap-1.5 truncate">
                <span
                  className="inline-block size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: 'var(--color-warning)' }}
                />
                <span className="text-text-muted">Pending:</span>
                <span className="text-text-primary font-mono">{pods.pending ?? 0}</span>
              </div>
              <div className="flex items-center gap-1.5 truncate">
                <span
                  className="inline-block size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: 'var(--color-accent)' }}
                />
                <span className="text-text-muted">Succeeded:</span>
                <span className="text-text-primary font-mono">{pods.succeeded ?? 0}</span>
              </div>
              <div className="flex items-center gap-1.5 truncate">
                <span
                  className="inline-block size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: 'var(--color-error)' }}
                />
                <span className="text-text-muted">Failed:</span>
                <span className="text-text-primary font-mono">{pods.failed ?? 0}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-text-muted my-auto font-mono text-sm italic">No pods</div>
        )}
        <span className="text-text-muted truncate text-[10.5px]">
          {errors.pods ? 'could not read' : 'Phase distribution'}
        </span>
      </button>

      {/* 3. Deployments */}
      <SimpleCard
        label="Deployments"
        value={deployments ? `${deployments.available}/${deployments.total}` : '—'}
        note={deployments ? 'available' : undefined}
        error={errors.deployments}
        onClick={() => onOpenKind('apps', 'deployments')}
      />

      {/* 4. StatefulSets */}
      <SimpleCard
        label="StatefulSets"
        value={statefulsets ? `${statefulsets.ready}/${statefulsets.total}` : '—'}
        note={statefulsets ? 'ready' : undefined}
        error={errors.statefulsets}
        onClick={() => onOpenKind('apps', 'statefulsets')}
      />

      {/* 5. DaemonSets */}
      <SimpleCard
        label="DaemonSets"
        value={daemonsets ? `${daemonsets.ready}/${daemonsets.total}` : '—'}
        note={daemonsets ? 'ready' : undefined}
        error={errors.daemonsets}
        onClick={() => onOpenKind('apps', 'daemonsets')}
      />

      {/* 6. Jobs */}
      <SimpleCard
        label="Jobs"
        value={jobs ? String(jobs.failed) : '—'}
        note={jobs ? (jobs.failed === 0 ? 'none failed' : `${jobs.failed} failed`) : undefined}
        error={errors.jobs}
        onClick={() => onOpenKind('batch', 'jobs')}
      />

      {/* 7. PVCs */}
      <SimpleCard
        label="PersistentVolumeClaims"
        value={
          persistentvolumeclaims
            ? `${persistentvolumeclaims.bound}/${persistentvolumeclaims.total}`
            : '—'
        }
        note={persistentvolumeclaims ? 'bound' : undefined}
        error={errors.persistentvolumeclaims}
        onClick={() => onOpenKind('', 'persistentvolumeclaims')}
      />

      {/* 8. Namespaces */}
      <SimpleCard
        label="Namespaces"
        value={namespaces !== undefined ? String(namespaces) : '—'}
        note={namespaces !== undefined ? 'available' : undefined}
        error={errors.namespaces}
        onClick={() => onOpenKind('', 'namespaces')}
      />

      {/* 9. Warning Events */}
      <SimpleCard
        label="Warning Events"
        value={warnings !== undefined ? String(warnings) : '—'}
        note={warnings !== undefined ? (warnings === 0 ? 'none' : 'recent warnings') : undefined}
        error={errors.events}
        onClick={() => onOpenKind('', 'events')}
      />
    </div>
  );
}
