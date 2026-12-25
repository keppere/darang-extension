import type { DashboardWidget, DashboardWidgetSource } from '@shared/types/query.types';
import { getWidgetSource } from '@host/renderer/widgetSources';
import { DEFAULT_TIMEOUT_MS } from './DashboardRunner';
import type { RunResult, WidgetRunDeps } from './executeWidget';
import { widgetMaxRows } from './widgetMaxRows';

/**
 * Runs a widget whose rows come from an extension. It goes through the dashboard's runner like a query, so a newer run
 * replaces it, the time limit ends it and closing the dashboard stops it: the source sees all three as an abort.
 */
export async function runSourceWidget(
  deps: Pick<WidgetRunDeps, 'runner' | 'setRunning' | 'setOutput' | 'setError'>,
  widget: DashboardWidget,
  source: DashboardWidgetSource
): Promise<RunResult> {
  const definition = getWidgetSource(source.kind);
  // The card says what is missing, for as long as it is missing: not an error to keep.
  if (!definition) return { status: 'skipped', reason: 'missing_source' };

  deps.setRunning(widget.id, true);
  const outcome = await deps.runner.run(widget.id, signal =>
    signal.aborted
      ? Promise.reject(new Error('Cancelled before it started.'))
      : definition.read(source.config, { signal, maxRows: widgetMaxRows(widget) })
  );
  switch (outcome.status) {
    case 'ok':
      deps.setOutput(widget.id, outcome.value);
      return outcome;
    case 'error':
      deps.setError(widget.id, outcome.error.message);
      return outcome;
    case 'timeout': {
      const seconds = Math.round((deps.runner.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000);
      deps.setError(widget.id, `Timed out after ${seconds} s.`);
      return outcome;
    }
    case 'superseded':
      return outcome;
  }
}
