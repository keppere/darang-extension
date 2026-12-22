import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type * as monaco from 'monaco-editor';
import type {
  DashboardWidget,
  DashboardWidgetType,
  DashboardWidgetOutput,
  DashboardVariable,
  DataTransformation,
  ThresholdStep,
  DashboardWidgetOptions
} from '@shared/types/query.types';
import type { DialectId } from '@shared/types/connection.types';
import {
  cancelWidgetQuery,
  connectHostConnection,
  executeWidgetQuery,
  listHostDatabases,
  loadHostDatabaseSchema,
  useHostConnections,
  useHostConnectionStatuses
} from '@host/renderer/query';
import { assessWidgetSql } from '@host/shared/sql';
import { dialectCore } from '@host/shared/dialects/registry';
import { PreviewRunTracker } from './previewRun';
import { offersQueryModeChoice } from '@host/renderer/dialects';
import {
  resolveTimeRange,
  expandQuery,
  detectWidgetType
} from '@ext/dashboard/renderer/utils/dashboard';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('widget-draft');

/** Rows the drawer's preview keeps; the dashboard run itself uses the widget's own cap. */
const PREVIEW_MAX_ROWS = 5_000;

// ── Sandbox split-pane sizing (SQL editor vs. Output Preview) ──
const MIN_SANDBOX_EDITOR_PX = 80;
const MIN_SANDBOX_PREVIEW_PX = 80;

const NO_DATABASES: string[] = [];

export interface UseWidgetDraftParams {
  widget: DashboardWidget;
  defaultConnectionId?: string;
  defaultDatabase?: string;
  dialect?: DialectId;
  onSave: (config: Partial<DashboardWidget>) => void;
  onClose: () => void;
  dashboardTimeRange?: string;
  dashboardRefreshInterval?: string;
  dashboardTimezone?: string;
}

export function useWidgetDraft({
  widget,
  defaultConnectionId,
  defaultDatabase,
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
  const [queryMode, setQueryMode] = useState<'sql' | 'esql'>(widget.queryMode || 'sql');

  const [connectionId, setConnectionId] = useState(
    widget.connectionId || defaultConnectionId || ''
  );
  const [database, setDatabase] = useState(widget.database || defaultDatabase || '');
  const offersQueryModes = offersQueryModeChoice(
    configs.find(c => c.id === (connectionId || defaultConnectionId))?.dialect || dialect
  );
  // ES|QL is a language of an Elasticsearch connection. Pointed at another engine the widget is plain
  // SQL again, whatever the draft remembers, and nothing of it is saved.
  const effectiveQueryMode: 'sql' | 'esql' | undefined = offersQueryModes ? queryMode : undefined;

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
      { color: 'green', value: null },
      { color: 'red', value: 80 }
    ]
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

  // Connection & DB resolution
  const [loadedDatabases, setDatabases] = useState<string[]>([]);
  const databases = connectionId ? loadedDatabases : NO_DATABASES;
  const [loadingDbs, setLoadingDbs] = useState(false);

  useEffect(() => {
    if (!connectionId) return;

    const loadDbs = async () => {
      setLoadingDbs(true);
      try {
        if (connectionStatuses[connectionId] !== 'connected') {
          await connectHostConnection(connectionId);
        }
        const dbList = await listHostDatabases(connectionId);
        setDatabases(dbList);

        if (database && dbList.includes(database)) {
          loadHostDatabaseSchema(connectionId, database);
        }
      } catch (err) {
        log.error('Failed to fetch databases', err);
      } finally {
        setLoadingDbs(false);
      }
    };

    loadDbs();
  }, [connectionId, database, connectionStatuses]);

  // Build complete normalized config object from the draft state
  const buildConfig = useCallback((): Partial<DashboardWidget> => {
    return {
      title: title ?? '',
      type: type ?? 'auto',
      sql: sql ?? '',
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
          }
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
      sql: editorRef.current?.getValue() ?? sql
    }),
    [buildConfig, sql]
  );

  // Snapshot initial configuration string on component mount
  const [initialConfigString] = useState(() => JSON.stringify(buildConfig()));

  // Compute dirty status by comparing current config with initial snapshot
  const isDirty = useMemo(() => {
    return JSON.stringify(buildConfig()) !== initialConfigString;
  }, [buildConfig, initialConfigString]);

  // Judged on the editor's value, not `isDirty`: text typed just before closing may not have reached `sql` yet (the editor
  // reports changes debounced), and it must still be saved.
  const handleRequestClose = useCallback(() => {
    const current = getCurrentConfig();
    if (JSON.stringify({ ...buildConfig(), sql: current.sql }) !== initialConfigString) {
      onSave(current);
    }
    onClose();
  }, [buildConfig, getCurrentConfig, initialConfigString, onSave, onClose]);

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

  const handleRunQuery = useCallback(async () => {
    const currentSql = editorRef.current?.getValue() ?? sql;

    const connId = connectionId || defaultConnectionId;
    if (!connId) {
      setRunError('No database connection selected.');
      return;
    }
    if (!currentSql.trim()) {
      setRunError('SQL query is empty.');
      return;
    }

    setIsRunning(true);
    setRunError(null);

    try {
      if (connectionStatuses[connId] !== 'connected') {
        await connectHostConnection(connId);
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
      const effectiveDialect = configs.find(c => c.id === connId)?.dialect || dialect;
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
      previewRun.start(connId, runId, seconds => {
        setRunError(`Timed out after ${seconds} s. The query was cancelled on the server.`);
        // The cancelled call may take a while to settle (or never): do not leave the spinner on.
        setIsRunning(false);
      });
      let res;
      let stale = false;
      try {
        res = await executeWidgetQuery({
          connectionId: connId,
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

      setPreviewOutput(output);

      // Auto-detect columns if unselected
      if (res.fields.length > 0) {
        const fieldNames = res.fields.map(f => f.name);
        if (!xAxisColumn || !fieldNames.includes(xAxisColumn)) {
          setXAxisColumn(fieldNames[0]);
        }
        if (!labelColumn || !fieldNames.includes(labelColumn)) {
          setLabelColumn(fieldNames[0]);
        }

        const numericFields = res.fields
          .filter(
            f =>
              f.type?.toLowerCase().includes('int') ||
              f.type?.toLowerCase().includes('float') ||
              f.type?.toLowerCase().includes('double') ||
              f.type?.toLowerCase().includes('decimal') ||
              f.type?.toLowerCase().includes('number') ||
              f.type?.toLowerCase().includes('numeric')
          )
          .map(f => f.name);

        const targetYs = numericFields.length > 0 ? numericFields : fieldNames.slice(1);
        if (yAxisColumns.length === 0) {
          setYAxisColumns(targetYs.slice(0, 3));
        }
        if (!valueColumn || !fieldNames.includes(valueColumn)) {
          setValueColumn(targetYs[0] || fieldNames[0]);
        }
      }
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
    defaultConnectionId,
    sql,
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
        }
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
    queryMode: effectiveQueryMode ?? 'sql',
    setQueryMode,
    offersQueryModes,
    connectionId,
    setConnectionId,
    database,
    setDatabase,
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
    databases,
    loadingDbs,
    isDirty,
    handleRequestClose,
    handleRunQuery,
    availableColumns,
    tempWidget,
    editorRef
  };
}
