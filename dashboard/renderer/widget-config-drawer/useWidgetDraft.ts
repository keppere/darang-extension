import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type * as monaco from 'monaco-editor';
import type {
  DashboardWidget,
  DashboardWidgetType,
  DashboardWidgetOutput,
  DashboardWidgetSource,
  DashboardVariable,
  DataTransformation,
  ThresholdStep,
  DashboardWidgetOptions,
  ValueMapping
} from '@shared/types/query.types';
import type { DialectId } from '@shared/types/connection.types';
import {
  cancelWidgetQuery,
  connectHostConnection,
  executeWidgetQuery,
  useHostConnections,
  useHostConnectionStatuses
} from '@host/renderer/query';
import { assessWidgetSql } from '@host/shared/sql';
import { dialectCore } from '@host/shared/dialects/registry';
import { mapColumns } from './mapColumns';
import { PreviewRunTracker } from './previewRun';
import { previewSource } from './previewSource';
import { offersQueryModeChoice } from '@host/renderer/dialects';
import {
  resolveTimeRange,
  expandQuery,
  detectWidgetType,
  type WidgetQueryMode
} from '@ext/dashboard/renderer/utils/dashboard';
import { errorMessage } from '@shared/utils/errors';

/** Rows the drawer's preview keeps; the dashboard run itself uses the widget's own cap. */
const PREVIEW_MAX_ROWS = 5_000;

// ── Sandbox split-pane sizing (SQL editor vs. Output Preview) ──
const MIN_SANDBOX_EDITOR_PX = 80;
const MIN_SANDBOX_PREVIEW_PX = 80;

/** What closing the drawer applies. A preview's result or error is not an edit, so running one saves nothing. */
function editedContent(config: Partial<DashboardWidget>): string {
  const { output: _output, error: _error, ...edited } = config;
  return JSON.stringify(edited);
}

export interface UseWidgetDraftParams {
  widget: DashboardWidget;
  dialect?: DialectId;
  onSave: (config: Partial<DashboardWidget>) => void;
  onClose: () => void;
  dashboardTimeRange?: string;
  dashboardRefreshInterval?: string;
  dashboardTimezone?: string;
}

export function useWidgetDraft({
  widget,
  dialect = 'mysql',
  onSave,
  onClose,
  dashboardTimeRange,
  dashboardTimezone
}: UseWidgetDraftParams) {
  const configs = useHostConnections();
  const connectionStatuses = useHostConnectionStatuses();
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  const [mainTab, setMainTab] = useState<'setup' | 'customize'>('setup');

  const [openAccordions, setOpenAccordions] = useState<Record<string, boolean>>({
    chartStyle: true,
    titles: false,
    series: false,
    legend: false,
    hAxis: false,
    vAxis: false,
    gridlines: false
  });

  // Accordion-style: opening a section closes every other one, so the panel
  // never grows into one long scroll of simultaneously-expanded sections.
  const toggleAccordion = (key: string) => {
    setOpenAccordions(prev => {
      if (prev[key]) return { ...prev, [key]: false };
      const next: Record<string, boolean> = {};
      for (const k of Object.keys(prev)) next[k] = false;
      next[key] = true;
      return next;
    });
  };

  const [title, setTitle] = useState(widget.title);
  const [type, setType] = useState<DashboardWidgetType>(widget.type);
  const [sql, setSql] = useState(widget.sql);
  const [widgetSource, setWidgetSource] = useState(widget.source);
  const [queryMode, setQueryMode] = useState<WidgetQueryMode>(widget.queryMode || 'sql');

  const [source, setSource] = useState({
    connectionId: widget.connectionId || '',
    database: widget.database || ''
  });
  const { connectionId, database } = source;
  const offersQueryModes = offersQueryModeChoice(
    configs.find(c => c.id === connectionId)?.dialect || dialect
  );
  // ES|QL and Query DSL are languages of an Elasticsearch connection. Pointed at another engine the widget is plain
  // SQL again, whatever the draft remembers, and nothing of it is saved.
  const effectiveQueryMode: WidgetQueryMode | undefined = offersQueryModes ? queryMode : undefined;

  const [timeRange, setTimeRange] = useState(widget.timeRange ?? '');
  const [refreshInterval, setRefreshInterval] = useState(widget.refreshInterval ?? '');
  const [maxRows, setMaxRows] = useState<number | undefined>(widget.maxRows);
  const [variables] = useState<DashboardVariable[]>(widget.variables || []);

  const [xAxisColumn, setXAxisColumn] = useState(widget.xAxisColumn || '');
  const [yAxisColumns, setYAxisColumns] = useState<string[]>(widget.yAxisColumns || []);
  const [labelColumn, setLabelColumn] = useState(widget.labelColumn || '');
  const [valueColumn, setValueColumn] = useState(widget.valueColumn || '');

  const [options, setOptions] = useState<DashboardWidgetOptions>(
    widget.options || { smooth: true, showLegend: true, colorPalette: 'default' }
  );

  const [unit, setUnit] = useState(widget.fieldConfig?.defaults?.unit || 'none');
  const [decimals, setDecimals] = useState<number>(widget.fieldConfig?.defaults?.decimals ?? 2);
  const [minBound, setMinBound] = useState<string>(
    widget.fieldConfig?.defaults?.min !== undefined ? String(widget.fieldConfig.defaults.min) : ''
  );
  const [maxBound, setMaxBound] = useState<string>(
    widget.fieldConfig?.defaults?.max !== undefined ? String(widget.fieldConfig.defaults.max) : ''
  );

  const [thresholdMode, setThresholdMode] = useState<'absolute' | 'percentage'>(
    widget.fieldConfig?.defaults?.thresholds?.mode || 'absolute'
  );
  const [thresholdSteps, setThresholdSteps] = useState<ThresholdStep[]>(
    widget.fieldConfig?.defaults?.thresholds?.steps || [
      { color: 'var(--color-success)', value: null },
      { color: 'var(--color-error)', value: 80 }
    ]
  );

  const [mappings, setMappings] = useState<ValueMapping[]>(
    widget.fieldConfig?.defaults?.mappings || []
  );

  const [legendShow, setLegendShow] = useState<boolean>(
    widget.options?.legend?.show ?? widget.options?.showLegend ?? true
  );
  const [legendMode, setLegendMode] = useState<'list' | 'table'>(
    widget.options?.legend?.displayMode || 'list'
  );
  const [legendPlacement, setLegendPlacement] = useState<'top' | 'bottom' | 'left' | 'right'>(
    widget.options?.legend?.placement || 'bottom'
  );
  const [legendCalcs, setLegendCalcs] = useState<
    ('min' | 'max' | 'avg' | 'sum' | 'last' | 'count')[]
  >(
    (widget.options?.legend?.calcs as ('min' | 'max' | 'avg' | 'sum' | 'last' | 'count')[]) || [
      'last'
    ]
  );

  const [transformations, setTransformations] = useState<DataTransformation[]>(
    widget.transformations || []
  );

  // The AI's `update_dashboard_widget` action writes straight into the
  // dashboard store, which can happen while this drawer is already open for
  // the same widget — `widget` below is a live, re-render-worthy prop in
  // that case, but every field above was seeded once via `useState` and
  // never looks at it again. Resync just the fields that actually changed
  // (the store only replaces references for keys the update touched, so a
  // per-field reference check tells externally-changed fields apart from
  // ones the user is mid-editing here that the update left alone).
  const prevWidgetRef = useRef(widget);
  useEffect(() => {
    const prev = prevWidgetRef.current;
    if (prev === widget) return;
    if (prev.title !== widget.title) setTitle(widget.title);
    if (prev.type !== widget.type) setType(widget.type);
    if (prev.sql !== widget.sql) setSql(widget.sql);
    if (prev.source !== widget.source) setWidgetSource(widget.source);
    if (prev.connectionId !== widget.connectionId || prev.database !== widget.database) {
      setSource({ connectionId: widget.connectionId || '', database: widget.database || '' });
    }
    if (prev.xAxisColumn !== widget.xAxisColumn) setXAxisColumn(widget.xAxisColumn || '');
    if (prev.yAxisColumns !== widget.yAxisColumns) setYAxisColumns(widget.yAxisColumns || []);
    if (prev.labelColumn !== widget.labelColumn) setLabelColumn(widget.labelColumn || '');
    if (prev.valueColumn !== widget.valueColumn) setValueColumn(widget.valueColumn || '');
    if (prev.options !== widget.options) {
      setOptions(widget.options || { smooth: true, showLegend: true, colorPalette: 'default' });
    }
    if (prev.timeRange !== widget.timeRange) setTimeRange(widget.timeRange ?? '');
    if (prev.refreshInterval !== widget.refreshInterval)
      setRefreshInterval(widget.refreshInterval ?? '');
    if (prev.maxRows !== widget.maxRows) setMaxRows(widget.maxRows);
    prevWidgetRef.current = widget;
  }, [widget]);

  const [previewOutput, setPreviewOutput] = useState<DashboardWidgetOutput | null>(
    widget.output || null
  );
  const [isRunning, setIsRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(widget.error || null);

  // Keys available for the "Series colors" customize section: distinct pie/doughnut
  // slice values for pie-like charts, else the selected y-axis series columns.
  const seriesColorKeys = useMemo(() => {
    const effectiveType = type === 'auto' ? detectWidgetType(previewOutput || null) : type;
    if (['pie', 'doughnut', 'pie3d'].includes(effectiveType)) {
      const rows = previewOutput?.rows || [];
      if (!labelColumn || rows.length === 0) return [];
      const seen = new Set<string>();
      for (const r of rows) {
        seen.add(String(r[labelColumn] ?? ''));
        if (seen.size >= 50) break;
      }
      return Array.from(seen);
    }
    return yAxisColumns;
  }, [type, previewOutput, labelColumn, yAxisColumns]);

  // ── Sandbox split-pane sizing: SQL editor vs. Output Preview, drag-resizable ──
  const sandboxPaneRef = useRef<HTMLDivElement>(null);
  const [editorPanePct, setEditorPanePct] = useState(60);
  const isResizingSandboxRef = useRef(false);

  const handleSandboxResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = sandboxPaneRef.current;
    if (!container) return;

    isResizingSandboxRef.current = true;

    const onMove = (moveEvent: MouseEvent) => {
      if (!isResizingSandboxRef.current) return;
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;

      const maxEditorPx = Math.max(MIN_SANDBOX_EDITOR_PX, rect.height - MIN_SANDBOX_PREVIEW_PX);
      const editorPx = Math.max(
        MIN_SANDBOX_EDITOR_PX,
        Math.min(maxEditorPx, moveEvent.clientY - rect.top)
      );
      setEditorPanePct((editorPx / rect.height) * 100);
    };
    const onUp = () => {
      isResizingSandboxRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  // Build complete normalized config object from the draft state
  const buildConfig = useCallback((): Partial<DashboardWidget> => {
    return {
      title: title ?? '',
      type: type ?? 'auto',
      sql: widgetSource ? '' : (sql ?? ''),
      source: widgetSource,
      connectionId: connectionId ?? '',
      database: database ?? '',
      xAxisColumn: xAxisColumn ?? '',
      yAxisColumns: yAxisColumns ?? [],
      labelColumn: labelColumn ?? '',
      valueColumn: valueColumn ?? '',
      options: {
        ...(options || {}),
        unit: unit || 'none',
        min: minBound !== '' ? Number(minBound) : undefined,
        max: maxBound !== '' ? Number(maxBound) : undefined,
        legend: {
          show: legendShow,
          displayMode: legendMode,
          placement: legendPlacement,
          calcs: legendCalcs
        }
      },
      fieldConfig: {
        defaults: {
          unit: unit || 'none',
          decimals,
          min: minBound !== '' ? Number(minBound) : undefined,
          max: maxBound !== '' ? Number(maxBound) : undefined,
          thresholds: {
            mode: thresholdMode,
            steps: thresholdSteps
          },
          // Absent rather than empty, so a widget saved before value mappings existed is not an edit.
          ...(mappings.length > 0 ? { mappings } : {})
        }
      },
      transformations: transformations ?? [],
      timeRange: timeRange || undefined,
      refreshInterval: refreshInterval || undefined,
      maxRows: maxRows ?? undefined,
      queryMode: effectiveQueryMode,
      output: previewOutput,
      error: runError || undefined
    };
  }, [
    title,
    type,
    sql,
    widgetSource,
    effectiveQueryMode,
    connectionId,
    database,
    xAxisColumn,
    yAxisColumns,
    labelColumn,
    valueColumn,
    options,
    unit,
    minBound,
    maxBound,
    legendShow,
    legendMode,
    legendPlacement,
    legendCalcs,
    decimals,
    thresholdMode,
    thresholdSteps,
    mappings,
    transformations,
    timeRange,
    refreshInterval,
    maxRows,
    previewOutput,
    runError
  ]);

  // The config as the editor holds it right now (the Monaco value can be ahead of `sql`).
  const getCurrentConfig = useCallback(
    (): Partial<DashboardWidget> => ({
      ...buildConfig(),
      ...(!widgetSource && { sql: editorRef.current?.getValue() ?? sql })
    }),
    [buildConfig, sql, widgetSource]
  );

  // Snapshot initial configuration string on component mount
  const [initialConfigString] = useState(() => editedContent(buildConfig()));

  // Compute dirty status by comparing current config with initial snapshot
  const isDirty = useMemo(() => {
    return editedContent(buildConfig()) !== initialConfigString;
  }, [buildConfig, initialConfigString]);

  // Judged on the editor's value, not `isDirty`: text typed just before closing may not have reached `sql` yet (the editor
  // reports changes debounced), and it must still be saved.
  const handleRequestClose = useCallback(() => {
    const current = getCurrentConfig();
    if (editedContent(current) !== initialConfigString) {
      onSave(current);
    }
    onClose();
  }, [getCurrentConfig, initialConfigString, onSave, onClose]);

  // The preview is bounded like a dashboard run: replaced by a newer one, cancelled when the drawer
  // closes, and stopped at the time limit, on the server too.
  const [previewRun] = useState(
    () =>
      new PreviewRunTracker({
        cancel: (connectionId, runId) => cancelWidgetQuery(connectionId, runId)
      })
  );
  useEffect(() => {
    return () => previewRun.cancelActive();
  }, [previewRun]);

  const changeWidgetSource = (next: DashboardWidgetSource | undefined) => {
    // The editor goes away with a query; it reports what was typed last too late for that.
    if (!widgetSource && editorRef.current) setSql(editorRef.current.getValue());
    // What an earlier choice showed is not a preview of this one.
    previewRun.cancelActive();
    setIsRunning(false);
    setPreviewOutput(null);
    setRunError(null);
    setWidgetSource(next);
  };

  const handleRunQuery = useCallback(async () => {
    const showPreview = (output: DashboardWidgetOutput) => {
      setPreviewOutput(output);
      const mapped = mapColumns(
        output.fields,
        {
          xAxisColumn,
          yAxisColumns,
          labelColumn,
          valueColumn
        },
        output.rows
      );
      setXAxisColumn(mapped.xAxisColumn);
      setYAxisColumns(mapped.yAxisColumns);
      setLabelColumn(mapped.labelColumn);
      setValueColumn(mapped.valueColumn);
    };

    if (widgetSource) {
      setIsRunning(true);
      setRunError(null);
      const result = await previewSource(previewRun, widgetSource, PREVIEW_MAX_ROWS);
      if (result.status === 'stale') return;
      setIsRunning(false);
      if (result.status === 'ok') showPreview(result.output);
      else setRunError(result.message);
      return;
    }

    const currentSql = editorRef.current?.getValue() ?? sql;

    if (!connectionId) {
      setRunError('Choose a connection for this widget.');
      return;
    }
    if (!currentSql.trim()) {
      setRunError('SQL query is empty.');
      return;
    }

    setIsRunning(true);
    setRunError(null);

    try {
      if (connectionStatuses[connectionId] !== 'connected') {
        await connectHostConnection(connectionId);
      }

      const { from, to } = resolveTimeRange(
        timeRange || dashboardTimeRange || '1h',
        dashboardTimezone
      );
      // Resolve dialect from the connection actually selected in this drawer right
      // now, not the `dialect` prop — that's computed by the parent from the widget's
      // last-saved connectionId, so it goes stale the moment the user picks a different
      // connection here without having saved yet (macros would then expand for the
      // wrong dialect and the server rejects the resulting SQL).
      const effectiveDialect = configs.find(c => c.id === connectionId)?.dialect || dialect;
      const effectiveMode = offersQueryModeChoice(effectiveDialect)
        ? (queryMode ?? 'sql')
        : undefined;
      const expandedSql = expandQuery(
        currentSql,
        variables,
        from,
        to,
        effectiveDialect,
        dashboardTimezone,
        effectiveMode
      );

      // The preview obeys the same rules as a run on the dashboard: read-only SQL, bounded rows.
      const verdict =
        (effectiveMode && effectiveMode !== 'sql'
          ? dialectCore(effectiveDialect)?.readOnlyGuard?.(expandedSql, effectiveMode)
          : undefined) ?? assessWidgetSql(expandedSql, effectiveDialect);
      if (!verdict.allowed) {
        setRunError(verdict.reason || 'Widgets can only run read-only queries.');
        return;
      }

      const runId = crypto.randomUUID();
      previewRun.start(connectionId, runId, seconds => {
        setRunError(`Timed out after ${seconds} s. The query was cancelled on the server.`);
        // The cancelled call may take a while to settle (or never): do not leave the spinner on.
        setIsRunning(false);
      });
      let res;
      let stale = false;
      try {
        res = await executeWidgetQuery({
          connectionId,
          sql: expandedSql,
          database: database || undefined,
          runId,
          maxRows: PREVIEW_MAX_ROWS,
          ...(effectiveMode ? { mode: effectiveMode } : {})
        });
      } catch (err) {
        // Cancelled by a newer run, by closing the drawer or by the time limit: that outcome was
        // already reported (or is no longer wanted), so the cancelled call's error is not shown.
        if (!previewRun.isCurrent(runId)) return;
        throw err;
      } finally {
        stale = !previewRun.isCurrent(runId);
        previewRun.finish(runId);
      }
      // A newer run took over while this one was finishing: its result is not the one wanted.
      if (stale) return;

      const output: DashboardWidgetOutput = {
        rows: res.rows,
        fields: res.fields,
        affectedRows: res.affectedRows,
        executionTimeMs: res.executionTimeMs,
        truncated: res.truncated,
        totalRows: res.totalRows
      };

      showPreview(output);
    } catch (err: unknown) {
      const msg = errorMessage(err);
      setRunError(msg);
    } finally {
      // A run that was replaced must not stop the spinner of the one that replaced it.
      if (!previewRun.hasActive()) setIsRunning(false);
    }
  }, [
    editorRef,
    connectionId,
    sql,
    widgetSource,
    database,
    connectionStatuses,
    xAxisColumn,
    labelColumn,
    valueColumn,
    yAxisColumns,
    timeRange,
    dashboardTimeRange,
    dashboardTimezone,
    variables,
    dialect,
    configs,
    queryMode,
    previewRun
  ]);

  const availableColumns = previewOutput?.fields.map(f => f.name) || [];

  const tempWidget: DashboardWidget = {
    ...widget,
    title,
    type,
    sql,
    source: widgetSource,
    queryMode: effectiveQueryMode,
    connectionId,
    database,
    xAxisColumn,
    yAxisColumns,
    labelColumn,
    valueColumn,
    options: {
      ...options,
      unit,
      min: minBound !== '' ? Number(minBound) : undefined,
      max: maxBound !== '' ? Number(maxBound) : undefined,
      legend: {
        show: legendShow,
        displayMode: legendMode,
        placement: legendPlacement,
        calcs: legendCalcs
      }
    },
    fieldConfig: {
      defaults: {
        unit,
        decimals,
        min: minBound !== '' ? Number(minBound) : undefined,
        max: maxBound !== '' ? Number(maxBound) : undefined,
        thresholds: {
          mode: thresholdMode,
          steps: thresholdSteps
        },
        ...(mappings.length > 0 ? { mappings } : {})
      }
    },
    transformations,
    timeRange: timeRange || undefined,
    refreshInterval: refreshInterval || undefined,
    maxRows: maxRows ?? undefined,
    variables,
    output: previewOutput,
    error: runError || undefined
  };

  return {
    configs,
    mainTab,
    setMainTab,
    openAccordions,
    toggleAccordion,
    title,
    setTitle,
    type,
    setType,
    sql,
    setSql,
    widgetSource,
    setWidgetSource: changeWidgetSource,
    queryMode: effectiveQueryMode ?? 'sql',
    setQueryMode,
    offersQueryModes,
    connectionId,
    database,
    setSource,
    timeRange,
    setTimeRange,
    refreshInterval,
    setRefreshInterval,
    maxRows,
    setMaxRows,
    xAxisColumn,
    setXAxisColumn,
    yAxisColumns,
    setYAxisColumns,
    labelColumn,
    setLabelColumn,
    valueColumn,
    setValueColumn,
    options,
    setOptions,
    unit,
    setUnit,
    decimals,
    setDecimals,
    minBound,
    setMinBound,
    maxBound,
    setMaxBound,
    thresholdMode,
    setThresholdMode,
    thresholdSteps,
    setThresholdSteps,
    mappings,
    setMappings,
    legendShow,
    setLegendShow,
    legendMode,
    setLegendMode,
    legendPlacement,
    setLegendPlacement,
    legendCalcs,
    setLegendCalcs,
    transformations,
    setTransformations,
    previewOutput,
    isRunning,
    runError,
    seriesColorKeys,
    sandboxPaneRef,
    editorPanePct,
    handleSandboxResizeMouseDown,
    isDirty,
    handleRequestClose,
    handleRunQuery,
    availableColumns,
    tempWidget,
    editorRef
  };
}
