import type { DialectId } from '@shared/types/connection.types';
import type { DashboardWidget, DashboardWidgetOutput } from '@shared/types/query.types';
import type { ExecuteWidgetParams, WidgetQueryResult } from '@host/renderer/query';
import { offersQueryModeChoice } from '@host/renderer/dialects';
import { dialectCore } from '@host/shared/dialects/registry';
import { resolveTimeRange, expandQuery } from '@ext/dashboard/renderer/utils/dashboard';
import { assessWidgetSql } from '@host/shared/sql';
import { type DashboardRunner, DEFAULT_TIMEOUT_MS } from './DashboardRunner';
import { errorMessage } from '@shared/utils/errors';
import { clamp } from '@shared/utils/math';

export interface WidgetRunDeps {
  runner: DashboardRunner;
  getConnectionConfig(id: string): { dialect: DialectId } | undefined;
  isConnected(id: string): boolean;
  connect(id: string): Promise<void>; // throws with the reason
  executeWidget: (params: ExecuteWidgetParams) => Promise<WidgetQueryResult>;
  /** Stops one run on the server (`queryApi.cancelWidget`). Optional: without it a timeout only stops waiting. */
  cancelQuery?(connectionId: string, runId: string): Promise<boolean>;
  setRunning(widgetId: string, running: boolean): void;
  setOutput(widgetId: string, output: DashboardWidgetOutput): void;
  setError(widgetId: string, message: string): void;
  now?: () => number;
}

export interface WidgetRunContext {
  defaultConnectionId?: string;
  defaultDatabase?: string;
  variables?: DashboardWidget['variables'];
  timeRange?: string;
  timezone?: string;
}

export type RunResult =
  | { status: 'ok'; value: WidgetQueryResult }
  | { status: 'error'; error: Error }
  | { status: 'timeout' }
  | { status: 'superseded' }
  | { status: 'skipped'; reason?: string };

export async function runWidget(
  deps: WidgetRunDeps,
  widget: DashboardWidget,
  ctx?: WidgetRunContext
): Promise<RunResult> {
  try {
    // 1. Empty SQL: return (as today, no error).
    if (!widget.sql.trim()) {
      return { status: 'skipped', reason: 'empty_sql' };
    }

    // 2. No connection id: "No connection selected. Configure a connection for this widget." (as today).
    const connId = widget.connectionId || ctx?.defaultConnectionId;
    const db = widget.database || ctx?.defaultDatabase;
    if (!connId) {
      const msg = 'No connection selected. Configure a connection for this widget.';
      deps.setError(widget.id, msg);
      return { status: 'error', error: new Error(msg) };
    }

    // 3. Connection config missing from the store: error "The connection for this widget was not found."
    //    Never fall back to 'mysql' (that fallback is the old bug).
    const config = deps.getConnectionConfig(connId);
    if (!config) {
      const msg = 'The connection for this widget was not found.';
      deps.setError(widget.id, msg);
      return { status: 'error', error: new Error(msg) };
    }

    // 4. Not connected: setRunning(true), connect, on failure setError("Could not connect: <reason>").
    if (!deps.isConnected(connId)) {
      deps.setRunning(widget.id, true);
      try {
        await deps.connect(connId);
      } catch (err: unknown) {
        const reason = errorMessage(err);
        const msg = `Could not connect: ${reason}`;
        deps.setError(widget.id, msg);
        return { status: 'error', error: new Error(msg) };
      }
    }

    // 5. Expand with resolveTimeRange + expandQuery(widget.sql, [...doc variables, ...widget variables], from, to, dialect, timezone).
    const timeRangeStr = widget.timeRange || ctx?.timeRange || '1h';
    const { from, to } = resolveTimeRange(timeRangeStr, ctx?.timezone);
    // A widget's own variable shadows a dashboard variable of the same name.
    const widgetVariableNames = new Set((widget.variables || []).map(v => v.name));
    const combinedVariables = [
      ...(ctx?.variables || []).filter(v => !widgetVariableNames.has(v.name)),
      ...(widget.variables || [])
    ];
    const effectiveMode = offersQueryModeChoice(config.dialect)
      ? (widget.queryMode ?? 'sql')
      : undefined;
    const expanded = expandQuery(
      widget.sql,
      combinedVariables,
      from,
      to,
      config.dialect,
      ctx?.timezone,
      effectiveMode
    );

    // 6. assessWidgetSql(expanded, dialect, mode): when not allowed, setError(verdict.reason). No run.
    const verdict =
      (effectiveMode && effectiveMode !== 'sql'
        ? dialectCore(config.dialect)?.readOnlyGuard?.(expanded, effectiveMode)
        : undefined) ?? assessWidgetSql(expanded, config.dialect);
    if (!verdict.allowed) {
      const msg = verdict.reason || 'Widgets can only run read-only queries.';
      deps.setError(widget.id, msg);
      return { status: 'error', error: new Error(msg) };
    }

    // 7. setRunning(true), then runner.run(widget.id, signal => deps.executeWidget({ connectionId, sql: expanded, database, runId: crypto.randomUUID(), maxRows: clamp(widget.maxRows ?? 10_000, 1, 100_000) })).
    deps.setRunning(widget.id, true);
    const rawMaxRows =
      typeof widget.maxRows === 'number' && Number.isFinite(widget.maxRows)
        ? widget.maxRows
        : 10_000;
    const maxRows = clamp(Math.round(rawMaxRows), 1, 100_000);

    // An abort (timeout, a newer run of the widget, the dashboard closing) cancels this one
    // statement on the server instead of leaving it running.
    let cancelOutcome: Promise<boolean> | undefined;

    const outcome = await deps.runner.run(widget.id, signal => {
      // Aborted before it started (superseded while queued, tab closing): do not start a statement
      // that no cancel could reach.
      if (signal.aborted) return Promise.reject(new Error('Cancelled before it started.'));

      const runId = crypto.randomUUID();
      const onAbort = () => {
        if (deps.cancelQuery) cancelOutcome = deps.cancelQuery(connId, runId).catch(() => false);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });

      return deps
        .executeWidget({
          connectionId: connId,
          sql: expanded,
          database: db,
          runId,
          maxRows,
          ...(effectiveMode ? { mode: effectiveMode } : {})
        })
        .finally(() => signal.removeEventListener('abort', onAbort));
    });

    // 8. Outcome:
    // ok -> setOutput({ rows, fields, affectedRows, executionTimeMs, truncated, totalRows });
    // error -> setError(error.message);
    // timeout -> setError("Timed out after N s. The server may still be running the query.")
    // superseded -> do nothing (a newer run owns the state).
    switch (outcome.status) {
      case 'ok': {
        deps.setOutput(widget.id, {
          rows: outcome.value.rows,
          fields: outcome.value.fields,
          affectedRows: outcome.value.affectedRows,
          executionTimeMs: outcome.value.executionTimeMs,
          truncated: outcome.value.truncated,
          totalRows: outcome.value.totalRows
        });
        return outcome;
      }
      case 'error': {
        deps.setError(widget.id, outcome.error.message);
        return outcome;
      }
      case 'timeout': {
        const timeoutMs = deps.runner.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        const seconds = Math.round(timeoutMs / 1000);
        // The abort fired the cancel; say whether the server confirmed it stopped the query.
        const cancelled = cancelOutcome ? await cancelOutcome : false;
        deps.setError(
          widget.id,
          cancelled
            ? `Timed out after ${seconds} s. The query was cancelled on the server.`
            : `Timed out after ${seconds} s. The server may still be running the query.`
        );
        return outcome;
      }
      case 'superseded': {
        return outcome;
      }
    }
  } catch (err: unknown) {
    const error = err instanceof Error ? err : new Error(String(err));
    deps.setError(widget.id, error.message);
    return { status: 'error', error };
  }
}
