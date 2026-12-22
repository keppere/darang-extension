import { useState } from 'react';
import { RefreshCw, AlertTriangle, Check, EllipsisVertical, Settings } from 'lucide-react';
import { Button, ContextMenu, Select, Tooltip, type MenuItem } from '@host/renderer/ui';
import { isForbiddenReason } from '@ext/kubernetes/renderer/metricsHistory.store';

export interface OverviewHeaderProps {
  clusterName: string;
  serverInfo?: string;
  readOnly?: boolean;
  nodeFilter: string;
  onNodeFilterChange: (filter: string) => void;
  allNodeNames: string[];
  timeRange: string;
  onTimeRangeChange: (range: string) => void;
  refreshInterval: string;
  onRefreshIntervalChange: (interval: string) => void;
  loading: boolean;
  onRefresh: () => void;
  lastUpdated: number | null;
  metricsAvailable: boolean | null;
  metricsReason?: string;
  clusterError?: string;
  isReachable?: boolean;
  onOpenMetricsSettings?: () => void;
}

export function OverviewHeader({
  clusterName,
  serverInfo,
  readOnly,
  nodeFilter,
  onNodeFilterChange,
  allNodeNames,
  timeRange,
  onTimeRangeChange,
  refreshInterval,
  onRefreshIntervalChange,
  loading,
  onRefresh,
  lastUpdated,
  metricsAvailable,
  metricsReason,
  clusterError,
  isReachable = true,
  onOpenMetricsSettings
}: OverviewHeaderProps) {
  const nodeOptions = [
    { value: 'all', label: 'All nodes' },
    { value: 'control-plane', label: 'Control plane' },
    { value: 'worker', label: 'Workers' },
    ...allNodeNames.map(name => ({ value: name, label: name }))
  ];

  // Two different things: how far back the usage charts reach, and how often the cluster is read again.
  const timeRangeOptions = [
    { value: '5m', label: 'Last 5 min' },
    { value: '15m', label: 'Last 15 min' },
    { value: '1h', label: 'Last 1 hour' },
    { value: '2h', label: 'Last 2 hours' }
  ];

  const refreshIntervalOptions = [
    { value: 'off', label: 'Off' },
    { value: '5s', label: '5 s' },
    { value: '15s', label: '15 s' },
    { value: '30s', label: '30 s' },
    { value: '60s', label: '60 s' }
  ];

  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);

  const choice = (
    options: { value: string; label: string }[],
    current: string,
    onPick: (value: string) => void
  ): MenuItem[] =>
    options.map(o => ({
      label: o.label,
      icon: o.value === current ? <Check size={12} /> : <span className="inline-block size-3" />,
      onClick: () => onPick(o.value)
    }));

  const labelOf = (options: { value: string; label: string }[], value: string) =>
    options.find(o => o.value === value)?.label ?? value;

  // The two settings are different things, so each is a submenu that names its current value.
  const menuItems: MenuItem[] = [
    {
      label: loading ? 'Refreshing…' : 'Refresh now',
      icon: <RefreshCw size={12} />,
      disabled: loading,
      onClick: onRefresh
    },
    { divider: true },
    {
      label: `History: ${labelOf(timeRangeOptions, timeRange)}`,
      children: choice(timeRangeOptions, timeRange, onTimeRangeChange)
    },
    {
      label: `Auto-refresh: ${labelOf(refreshIntervalOptions, refreshInterval)}`,
      children: choice(refreshIntervalOptions, refreshInterval, onRefreshIntervalChange)
    },
    ...(onOpenMetricsSettings
      ? [
          { divider: true as const },
          {
            label: 'Metrics settings…',
            icon: <Settings size={12} />,
            onClick: onOpenMetricsSettings
          }
        ]
      : [])
  ];

  const updatedTime = lastUpdated
    ? new Date(lastUpdated).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : null;

  return (
    <div className="border-border flex shrink-0 flex-col border-b">
      <div className="flex min-h-[calc(var(--header-height)-1px)] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1">
        {/* The name and address give way first: the controls on the right never shrink, they wrap instead. */}
        <div className="flex min-w-40 flex-1 items-center gap-3">
          <span className="text-text-primary max-w-full shrink-0 truncate text-sm font-semibold">
            {clusterName}
          </span>
          {serverInfo && (
            <span className="text-text-muted min-w-0 truncate text-xs" title={serverInfo}>
              {serverInfo}
            </span>
          )}
          {readOnly && (
            <span className="border-border text-text-muted shrink-0 rounded border px-1.5 text-[10px] leading-4">
              Read-only
            </span>
          )}
        </div>

        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          {updatedTime && (
            <span className="text-text-muted text-xs">
              {isReachable
                ? `Updated ${updatedTime}`
                : `Last updated ${updatedTime}, the cluster is not reachable`}
            </span>
          )}

          <div className="w-32">
            <Select
              size="sm"
              aria-label="Node filter"
              options={nodeOptions}
              value={nodeFilter}
              onChange={e => onNodeFilterChange(e.target.value)}
            />
          </div>

          <Tooltip content="Refresh and chart settings">
            <span className="inline-flex">
              <Button
                variant="icon"
                size="sm"
                aria-label="More options"
                aria-haspopup="menu"
                icon={<EllipsisVertical size={14} />}
                loading={loading}
                onClick={e => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setMenuAt({ x: rect.right - 220, y: rect.bottom + 4 });
                }}
              />
            </span>
          </Tooltip>
          {menuAt && (
            <ContextMenu
              x={Math.max(8, menuAt.x)}
              y={menuAt.y}
              items={menuItems}
              onClose={() => setMenuAt(null)}
            />
          )}
        </div>
      </div>

      {clusterError && isReachable && (
        <div className="text-error bg-error/10 border-border-subtle border-t px-4 py-2 text-xs">
          {clusterError}
        </div>
      )}

      {metricsAvailable === false && isReachable && (
        <div className="bg-warning/10 text-warning border-border-subtle flex items-center gap-2 border-t px-4 py-1.5 text-xs">
          <AlertTriangle size={13} className="shrink-0" />
          <span>
            {isForbiddenReason(metricsReason)
              ? `Not allowed to read cluster metrics: ${metricsReason}`
              : 'metrics-server is not installed or available in this cluster.'}
          </span>
        </div>
      )}
    </div>
  );
}
