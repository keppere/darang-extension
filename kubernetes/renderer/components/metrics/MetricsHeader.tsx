import { Cpu, MemoryStick, ArrowUpDown, HardDrive, RefreshCw, Settings } from 'lucide-react';
import { Button, Select, SegmentedControl, Tooltip } from '@host/renderer/ui';
import {
  formatAvailableSpan,
  isRangeDisabled,
  TIME_RANGE_OPTIONS
} from '@ext/kubernetes/renderer/metricsPanels';
import type { KubeMetricCategory, KubePromRange } from '@ext/kubernetes/shared/types';

export interface MetricsHeaderProps {
  visibleCategories: KubeMetricCategory[];
  activeCategory: KubeMetricCategory;
  onCategoryChange: (cat: KubeMetricCategory) => void;
  using: 'prometheus' | 'metrics-server' | 'none';
  promRange: KubePromRange;
  onPromRangeChange: (range: KubePromRange) => void;
  effectiveMsRangeMs: number;
  availableSpanMs: number;
  onMsRangeChange: (rangeMs: number) => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
}

const CATEGORY_META: Record<
  KubeMetricCategory,
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  cpu: { label: 'CPU', icon: Cpu },
  memory: { label: 'Memory', icon: MemoryStick },
  network: { label: 'Network', icon: ArrowUpDown },
  filesystem: { label: 'Filesystem', icon: HardDrive }
};

/** The collected ranges of metrics-server, worded like the Prometheus ones. */
const MS_RANGE_LABELS: Record<number, string> = {
  [5 * 60 * 1000]: '5 minutes',
  [15 * 60 * 1000]: '15 minutes',
  [60 * 60 * 1000]: '1 hour',
  [120 * 60 * 1000]: '2 hours'
};

const PROM_RANGE_OPTIONS: Array<{ value: KubePromRange; label: string }> = [
  { value: '1h', label: '1 hour' },
  { value: '2h', label: '2 hours' },
  { value: '4h', label: '4 hours' },
  { value: '24h', label: '24 hours' },
  { value: '48h', label: '48 hours' },
  { value: '1w', label: '1 week' },
  { value: '1mo', label: '1 month' },
  { value: '2mo', label: '2 months' }
];

export function MetricsHeader({
  visibleCategories,
  activeCategory,
  onCategoryChange,
  using,
  promRange,
  onPromRangeChange,
  effectiveMsRangeMs,
  availableSpanMs,
  onMsRangeChange,
  onRefresh,
  onOpenSettings
}: MetricsHeaderProps) {
  if (using === 'none') {
    return (
      <div className="border-border-subtle flex items-center justify-end border-b pb-2">
        <Tooltip content="Metrics settings">
          <Button variant="icon" size="sm" aria-label="Metrics settings" onClick={onOpenSettings}>
            <Settings className="size-3.5" />
          </Button>
        </Tooltip>
      </div>
    );
  }

  const categoryOptions = visibleCategories.map(cat => {
    const meta = CATEGORY_META[cat];
    const Icon = meta.icon;
    return {
      value: cat,
      label: (
        <span className="flex items-center gap-1.5">
          <Icon className="size-3.5" />
          <span>{meta.label}</span>
        </span>
      ),
      title: meta.label
    };
  });

  return (
    <div className="border-border-subtle flex flex-wrap items-center justify-between gap-2 border-b pb-2">
      {/* Category Tabs: CPU, Memory, Network, Filesystem */}
      <SegmentedControl
        size="sm"
        value={activeCategory}
        onChange={val => onCategoryChange(val as KubeMetricCategory)}
        ariaLabel="Metric category"
        options={categoryOptions}
      />

      {/* Right controls: Range control, Refresh, Settings gear */}
      <div className="flex items-center gap-1.5">
        {using === 'prometheus' ? (
          <div className="w-32">
            <Select
              size="sm"
              aria-label="Time range"
              value={promRange}
              options={PROM_RANGE_OPTIONS}
              onChange={e => onPromRangeChange(e.target.value as KubePromRange)}
            />
          </div>
        ) : (
          <div className="w-40">
            <Select
              size="sm"
              aria-label="Time range"
              value={String(effectiveMsRangeMs)}
              options={TIME_RANGE_OPTIONS.map(opt => {
                // What metrics-server has been read for since this cluster was opened: a longer range has nothing yet.
                const disabled = isRangeDisabled(opt.ms, availableSpanMs);
                const chosen = opt.ms === effectiveMsRangeMs;
                return {
                  value: String(opt.ms),
                  label:
                    disabled && !chosen
                      ? `${MS_RANGE_LABELS[opt.ms] ?? opt.label} (${formatAvailableSpan(availableSpanMs)} so far)`
                      : (MS_RANGE_LABELS[opt.ms] ?? opt.label),
                  disabled: disabled && !chosen
                };
              })}
              onChange={e => onMsRangeChange(Number(e.target.value))}
            />
          </div>
        )}

        {/* metrics-server is read on its own 15 s tick: there is nothing to read again by hand. Named apart from the object page's own Refresh. */}
        {using === 'prometheus' && (
          <Tooltip content="Refresh metrics">
            <Button variant="icon" size="sm" aria-label="Refresh metrics" onClick={onRefresh}>
              <RefreshCw className="size-3.5" />
            </Button>
          </Tooltip>
        )}

        <Tooltip content="Metrics settings">
          <Button variant="icon" size="sm" aria-label="Metrics settings" onClick={onOpenSettings}>
            <Settings className="size-3.5" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
