import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';

/**
 * Strip runtime execution state (output, isRunning, error, lastRunAt) from a widget.
 * Runtime-only fields in DashboardWidget: output, isRunning, error, lastRunAt.
 * Returns a new object without mutating the input widget.
 */
export function stripWidgetRunState(widget: DashboardWidget): DashboardWidget {
  // A corrupt document can hold `null` in `widgets`; `validateDashboardJson` rejects it on load.
  if (!widget || typeof widget !== 'object') return widget;
  const {
    output: _output,
    isRunning: _isRunning,
    error: _error,
    lastRunAt: _lastRunAt,
    ...rest
  } = widget;
  return rest;
}

/**
 * Return a copy of the dashboard document with runtime execution state stripped from every widget.
 * Does not mutate the input document. Tolerates undefined widgets (treats as []).
 */
export function toPersistedDashboard(doc: DashboardDocument): DashboardDocument {
  const widgets = (doc?.widgets ?? []).map(stripWidgetRunState);
  return {
    ...doc,
    widgets
  };
}

/**
 * Serialize a dashboard document to JSON, ensuring no runtime execution state is persisted.
 * Pretty-prints with 2-space indentation when opts.pretty is true; otherwise outputs compact JSON.
 */
export function serializeDashboard(doc: DashboardDocument, opts?: { pretty?: boolean }): string {
  return JSON.stringify(toPersistedDashboard(doc), null, opts?.pretty ? 2 : undefined);
}

/** Whether two dashboards save the same: they may differ in results, errors and running state. */
export function hasSamePersistedContent(a: DashboardDocument, b: DashboardDocument): boolean {
  return serializeDashboard(a) === serializeDashboard(b);
}

/**
 * Validate raw JSON string before loading a dashboard document.
 * Must be a non-null object, and widgets (if present) must be an array.
 */
export function validateDashboardJson(
  raw: string,
  source: 'file' | 'cloud' = 'file'
): { ok: true; doc: DashboardDocument } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error:
        source === 'file' ? 'The file is not valid JSON' : 'The cloud document is not valid JSON'
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error:
        source === 'file'
          ? 'The dashboard file is not a valid dashboard object'
          : 'The cloud document is not a valid dashboard object'
    };
  }

  const doc = parsed as Record<string, unknown>;
  if (doc.widgets !== undefined && !Array.isArray(doc.widgets)) {
    return {
      ok: false,
      error:
        source === 'file'
          ? 'The dashboard file has no widget list'
          : 'The cloud dashboard has no widget list'
    };
  }

  // Reject rather than drop: a silently dropped widget would be lost on the next save.
  if (Array.isArray(doc.widgets) && doc.widgets.some(w => typeof w !== 'object' || w === null)) {
    return {
      ok: false,
      error:
        source === 'file'
          ? 'The dashboard file contains an invalid widget entry'
          : 'The cloud dashboard contains an invalid widget entry'
    };
  }

  return { ok: true, doc: parsed as DashboardDocument };
}
