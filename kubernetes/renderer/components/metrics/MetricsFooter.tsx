import { Button } from '@host/renderer/ui';
import type { KubeMetricsSource, KubePromRangeResult } from '@ext/kubernetes/shared/types';
import { useKubeZone } from '@ext/kubernetes/renderer/kubeTime';
import { formatInstant } from '@host/renderer/time';

export interface MetricsFooterProps {
  using: 'prometheus' | 'metrics-server' | 'none';
  sourceConfig: KubeMetricsSource;
  promResult: KubePromRangeResult | null;
  promReason?: string;
  /** Automatic mode has not heard yet whether there is a Prometheus: nothing is said about it. */
  detecting?: boolean;
  /** Whether the cluster has a Prometheus (`true`, `false`, or `null` before it is known). */
  promDetected?: boolean | null;
  /** The Prometheus Service detection found. */
  detectedSource?: string;
  /** The object has no pods to chart: no query is made, but the source is still named. */
  noTarget?: boolean;
  onOpenSettings: () => void;
}

function formatReadTime(ts: number, zone: string): string {
  const formatted = formatInstant(new Date(ts), zone);
  if (formatted) {
    const time = formatted.split(' ')[1];
    if (time) return time.replace(/\.\d+$/, '');
  }
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function MetricsFooter({
  using,
  sourceConfig,
  promResult,
  promReason,
  detecting,
  promDetected,
  detectedSource,
  noTarget,
  onOpenSettings
}: MetricsFooterProps) {
  const zone = useKubeZone();
  if (using === 'none') {
    return null;
  }

  if (using === 'prometheus') {
    // Nothing to chart (a Service with no pods): there was no query, so there is no answer to blame; the source is still the cluster's.
    if (noTarget) {
      return (
        <div className="border-border-subtle text-text-muted flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
          {detectedSource ? `Prometheus · ${detectedSource}` : 'Prometheus'}
        </div>
      );
    }
    // The query has not answered yet: Prometheus is the source, so say that and nothing false about it.
    if (!promResult) {
      return (
        <div className="border-border-subtle text-text-muted flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
          {detectedSource ? `Prometheus · ${detectedSource}` : 'Looking for Prometheus…'}
        </div>
      );
    }
    if (!promResult.available) {
      const reason = promReason || promResult.reason || 'No Prometheus found';
      return (
        <div className="border-border-subtle flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
          <span className="text-warning">{reason}</span>
          <span className="text-text-muted">·</span>
          <Button
            variant="ghost"
            size="sm"
            className="text-accent h-auto p-0 text-xs font-normal hover:underline"
            onClick={onOpenSettings}
          >
            Open settings
          </Button>
        </div>
      );
    }

    const parts = ['Prometheus'];
    if (promResult.source) {
      parts.push(promResult.source);
    }
    if (promResult.readAt) {
      parts.push(`read ${formatReadTime(promResult.readAt, zone)}`);
    }

    return (
      <div className="border-border-subtle text-text-muted flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
        {parts.join(' · ')}
      </div>
    );
  }

  // using === 'metrics-server'. "No Prometheus found" is said only once detection has said so; before that nothing false is shown.
  const text =
    sourceConfig === 'auto' && detecting
      ? 'Looking for Prometheus…'
      : sourceConfig === 'auto' && promDetected === false
        ? 'metrics-server · No Prometheus found'
        : sourceConfig === 'auto' && promDetected === true
          ? 'metrics-server · Prometheus has no data for this object'
          : 'metrics-server · since you opened this cluster';

  return (
    <div className="border-border-subtle text-text-muted flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
      {text}
    </div>
  );
}
