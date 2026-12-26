import { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import type { DashboardWidget } from '@shared/types/query.types';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { DashboardSaveError } from '@ext/dashboard/renderer/DashboardSaveError';
import {
  loadCloudDocuments,
  updateHostExtensionTabPayload,
  useActiveHostTabId,
  useHostTab
} from '@host/renderer/cloudDocuments';
import { useHostConnections } from '@host/renderer/query';
import { useThemeBase } from '@host/renderer/uiState';
import {
  dashboardTabDocId,
  dashboardTabFilePath,
  dashboardTabMode
} from '@ext/dashboard/renderer/dashboardTabRef';
import { WidgetConfigDrawer } from './widget-config-drawer';
import { DashboardToolbar } from './DashboardToolbar';
import { WidgetCard } from './WidgetCard';
import { startingSource } from './widgetSource';
import { WidgetFullscreen } from './WidgetFullscreen';
import { useGridInteractions } from './useGridInteractions';
import { Button } from '@host/renderer/ui';
import { DashboardRunner } from './execution/DashboardRunner';
import { dashboardRunners, runDashboardWidget } from '@ext/dashboard/renderer/dashboardRun';
import { useSourceWidgets } from './execution/useSourceWidgets';
import { useWidgetRefresh } from './execution/useWidgetRefresh';
import {
  queryWidgets,
  widgetsFollowingDashboardTimeRange,
  widgetsReferencingVariable,
  globalTimeRangeFromKey,
  lastUpdatedAt,
  overriddenWidgetCount,
  refreshWidgets
} from './execution/dashboardContextActions';
import { effectiveTimeRange } from './execution/effectiveContext';
import { useDashboardShortcuts } from './useDashboardShortcuts';
import { useResponsiveStacking, getStackedWidgetOrder } from './layout/responsiveStacking';

interface Props {
  tabId: string;
}

const ROW_HEIGHT = 100; // 100px per row grid unit

export function DashboardEditor({ tabId }: Props) {
  const doc = useDashboardStore(s => s.dashboards[tabId]);
  const loadError = useDashboardStore(s => s.loadErrors[tabId]);

  const configs = useHostConnections();
  const computedTheme = useThemeBase();

  const tab = useHostTab(tabId);
  const isEditMode = dashboardTabMode(tab) === 'edit';
  const isTabActive = useActiveHostTabId() === tabId;

  const runnerRef = useRef<DashboardRunner | null>(null);
  /** Set once the first load of this dashboard has been run; reset when the runner is torn down. */
  const autoRanRef = useRef(false);

  // The runner is created and disposed with the effect, so a StrictMode remount gets a fresh one.
  useEffect(() => {
    const runner = new DashboardRunner();
    runnerRef.current = runner;
    // Let the runtime refresh widgets through this runner (it owns the queue and the timeouts).
    const unregister = dashboardRunners.register(tabId, runner);
    return () => {
      unregister();
      runner.dispose();
      runnerRef.current = null;
      // Disposing resolves every pending run as superseded, which leaves `isRunning` set and the
      // first-load run unfinished: clear the flags and let the next mount run the widgets again.
      autoRanRef.current = false;
      const current = useDashboardStore.getState().dashboards[tabId];
      for (const w of current?.widgets ?? []) {
        if (w.isRunning) useDashboardStore.getState().setWidgetRunning(tabId, w.id, false);
      }
    };
  }, [tabId]);

  const [configWidgetId, setConfigWidgetId] = useState<string | null>(null);
  const [fullscreenWidgetId, setFullscreenWidgetId] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const gridContainerRef = useRef<HTMLDivElement>(null);

  const { isStacked } = useResponsiveStacking(scrollContainerRef, isEditMode);

  const { active, preview, onDragStart, onResizeStart, onKeyDown, announcement } =
    useGridInteractions({
      tabId,
      isEditMode,
      isStacked,
      containerRef: gridContainerRef,
      rowHeight: ROW_HEIGHT
    });

  const canUndo = useDashboardStore(s => (s.history?.[tabId]?.past.length ?? 0) > 0);
  const canRedo = useDashboardStore(s => (s.history?.[tabId]?.future.length ?? 0) > 0);

  // ── Widget Execution Helper ────────────────────────────────────
  const executeWidgetQuery = useCallback(
    async (widget: DashboardWidget) => {
      const runner = runnerRef.current;
      if (!runner) return;
      // The run itself is shared with the runtime's `refreshDashboard*` (`runtime/dashboardRun`).
      await runDashboardWidget(runner, tabId, widget);
    },
    [tabId]
  );

  const handleUndo = useCallback(() => {
    const invalidatedIds = useDashboardStore.getState().undo(tabId);
    if (invalidatedIds.length > 0) {
      const currentWidgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
      const toRun = currentWidgets.filter(w => invalidatedIds.includes(w.id));
      toRun.forEach(w => executeWidgetQuery(w));
    }
  }, [tabId, executeWidgetQuery]);

  const handleRedo = useCallback(() => {
    const invalidatedIds = useDashboardStore.getState().redo(tabId);
    if (invalidatedIds.length > 0) {
      const currentWidgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
      const toRun = currentWidgets.filter(w => invalidatedIds.includes(w.id));
      toRun.forEach(w => executeWidgetQuery(w));
    }
  }, [tabId, executeWidgetQuery]);

  useDashboardShortcuts({
    tabId,
    isActive: isTabActive,
    isDrawerOpen: configWidgetId !== null,
    canUndo,
    canRedo,
    onUndo: handleUndo,
    onRedo: handleRedo
  });

  const setDashboardMode = useCallback(
    (mode: 'view' | 'edit') => {
      updateHostExtensionTabPayload<'dashboard'>(tabId, 'dashboard', prev => ({
        ...prev,
        mode
      }));
    },
    [tabId]
  );

  const widgets = useMemo(() => doc?.widgets || [], [doc?.widgets]);
  const displayedWidgets = useMemo(() => {
    return isStacked ? getStackedWidgetOrder(widgets) : widgets;
  }, [widgets, isStacked]);

  // ── Compute total container height based on max bottom widget ──
  const maxGridHeight = useCallback(() => {
    let maxBottom = 4; // Minimum 4 rows
    for (const w of widgets) {
      const box = preview && preview[w.id] ? preview[w.id] : w;
      if (box.y + box.h > maxBottom) maxBottom = box.y + box.h;
    }
    const extra = isEditMode ? 50 : 20;
    return maxBottom * ROW_HEIGHT + extra;
  }, [widgets, isEditMode, preview]);

  const handleRunIfIdle = useCallback(
    (widget: DashboardWidget) => {
      if (!runnerRef.current || runnerRef.current.isBusy(widget.id)) return;
      executeWidgetQuery(widget);
    },
    [executeWidgetQuery]
  );

  const dashboardRefreshInterval = doc?.refreshInterval;
  const refreshedWidgets = useMemo(
    () => refreshWidgets(widgets, { refreshInterval: dashboardRefreshInterval }),
    [widgets, dashboardRefreshInterval]
  );

  useWidgetRefresh({
    widgets: refreshedWidgets,
    isTabActive,
    runIfIdle: handleRunIfIdle
  });

  const handleRunAllWidgets = useCallback(async () => {
    const currentWidgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
    await Promise.all(currentWidgets.map(w => executeWidgetQuery(w)));
  }, [tabId, executeWidgetQuery]);

  useSourceWidgets({ widgets: doc?.widgets, isTabActive, run: executeWidgetQuery });

  const handleTimeRangeChange = useCallback(
    (key: string) => {
      useDashboardStore.getState().setDashboardTimeRange(tabId, globalTimeRangeFromKey(key));
      const currentWidgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
      const toRun = widgetsFollowingDashboardTimeRange(currentWidgets);
      toRun.forEach(w => executeWidgetQuery(w));
    },
    [tabId, executeWidgetQuery]
  );

  const handleTimezoneChange = useCallback(
    (tz: string) => {
      useDashboardStore.getState().setDashboardTimezone(tabId, tz);
      const currentWidgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
      queryWidgets(currentWidgets).forEach(w => executeWidgetQuery(w));
    },
    [tabId, executeWidgetQuery]
  );

  const handleRefreshIntervalChange = useCallback(
    (key: string) => {
      useDashboardStore.getState().setDashboardRefreshInterval(tabId, key);
    },
    [tabId]
  );

  const handleVariableChange = useCallback(
    (name: string, value: string | string[]) => {
      useDashboardStore.getState().updateDashboardVariableValue(tabId, name, value);
      const currentWidgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
      const toRun = widgetsReferencingVariable(currentWidgets, name);
      toRun.forEach(w => executeWidgetQuery(w));
    },
    [tabId, executeWidgetQuery]
  );

  const handleResetOverrides = useCallback(() => {
    useDashboardStore.getState().clearWidgetOverrides(tabId);
    const currentWidgets = useDashboardStore.getState().dashboards[tabId]?.widgets ?? [];
    queryWidgets(currentWidgets).forEach(w => executeWidgetQuery(w));
  }, [tabId, executeWidgetQuery]);

  const handleFullscreen = useCallback((widgetId: string) => {
    // One surface at a time: Escape closes the full-screen view, not the drawer behind it too.
    setConfigWidgetId(null);
    setFullscreenWidgetId(widgetId);
  }, []);

  // ── Auto-run every query the first time this dashboard's document loads (`useSourceWidgets` starts the others) ──
  useEffect(() => {
    if (autoRanRef.current || !doc) return;
    autoRanRef.current = true;
    queryWidgets(doc.widgets).forEach(w => executeWidgetQuery(w));
  }, [doc, executeWidgetQuery]);

  if (!doc) {
    if (loadError) {
      return (
        <div className="bg-bg-base flex h-full w-full flex-col items-center justify-center p-6 text-center">
          <div className="border-border bg-bg-surface flex max-w-md flex-col items-center gap-3 rounded-md border p-6 shadow-sm">
            <div className="text-text-primary text-sm font-semibold">
              Couldn&apos;t open this dashboard
            </div>
            <div className="text-text-secondary text-xs">{loadError}</div>
            {dashboardTabFilePath(tab) && (
              <div className="text-text-muted bg-bg-base border-border max-w-full rounded border px-2 py-1 font-mono text-xs break-all">
                {dashboardTabFilePath(tab)}
              </div>
            )}
            <div className="mt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  // A cloud list that failed to load is only fetched again here.
                  if (dashboardTabDocId(tab)) void loadCloudDocuments();
                  useDashboardStore.getState().clearLoadError(tabId);
                }}
              >
                Retry
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="bg-bg-base flex h-full w-full flex-col">
        <div className="text-text-muted p-6">Loading dashboard…</div>
      </div>
    );
  }

  const isAnyRunning = widgets.some(w => w.isRunning);
  const configWidget = widgets.find(w => w.id === configWidgetId);
  const fullscreenWidget = fullscreenWidgetId
    ? widgets.find(w => w.id === fullscreenWidgetId)
    : undefined;

  return (
    <div className="bg-bg-base flex h-full w-full flex-col overflow-hidden font-sans">
      {/* ── Screen Reader Live Region ──────── */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {/* ── Dashboard Top Toolbar Header ───── */}
      <DashboardToolbar
        isEditMode={isEditMode}
        isRunning={isAnyRunning}
        onRunAll={handleRunAllWidgets}
        onToggleEditMode={() => setDashboardMode(isEditMode ? 'view' : 'edit')}
        onAddWidget={() =>
          useDashboardStore.getState().addWidget(tabId, 'auto', startingSource(doc))
        }
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={handleUndo}
        onRedo={handleRedo}
        timeRange={effectiveTimeRange({}, doc)}
        onTimeRangeChange={handleTimeRangeChange}
        refreshInterval={doc.refreshInterval ?? 'off'}
        onRefreshIntervalChange={handleRefreshIntervalChange}
        timezone={doc.metadata?.timezone || 'local'}
        onTimezoneChange={handleTimezoneChange}
        overriddenWidgetCount={overriddenWidgetCount(widgets)}
        onResetOverrides={handleResetOverrides}
        variables={doc.variables}
        onVariableChange={handleVariableChange}
        lastUpdatedAt={lastUpdatedAt(widgets)}
      />

      <DashboardSaveError tabId={tabId} />

      {/* ── Scrollable Grid Canvas ───────────────────────────────── */}
      <div ref={scrollContainerRef} className="flex-1 overflow-auto p-4">
        <div
          ref={gridContainerRef}
          className={`bg-bg-base relative min-h-[250px] w-full rounded ${
            isStacked
              ? 'flex flex-col gap-4'
              : isEditMode
                ? 'border-border min-w-[768px] border border-dashed bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-size-[calc(100%/12)_100px]'
                : ''
          }`}
          style={{ height: isStacked ? 'auto' : maxGridHeight() }}
        >
          {/* Render Snapping Ghost Card */}
          {!isStacked && active && preview && preview[active.widgetId] && (
            <div
              className="bg-accent/15 border-accent pointer-events-none absolute z-50 box-border rounded-md border-2 border-dashed"
              style={{
                left: `${(preview[active.widgetId].x / 12) * 100}%`,
                width: `${(preview[active.widgetId].w / 12) * 100}%`,
                top: `${preview[active.widgetId].y * ROW_HEIGHT}px`,
                height: `${preview[active.widgetId].h * ROW_HEIGHT}px`
              }}
            />
          )}

          {displayedWidgets.map(widget => {
            const isTargetOfActive = active?.widgetId === widget.id;
            const previewBox = preview ? preview[widget.id] : null;

            const isLayoutChanged =
              previewBox &&
              (previewBox.x !== widget.x ||
                previewBox.y !== widget.y ||
                previewBox.w !== widget.w ||
                previewBox.h !== widget.h);

            const cardLayout = isTargetOfActive || isLayoutChanged ? previewBox : null;
            const cardDragOffset =
              isTargetOfActive && active
                ? { x: active.deltaX, y: active.deltaY, kind: active.kind }
                : null;

            return (
              <WidgetCard
                key={widget.id}
                widget={widget}
                tabId={tabId}
                isEditMode={isEditMode}
                isStacked={isStacked}
                theme={computedTheme}
                rowHeight={ROW_HEIGHT}
                layout={cardLayout}
                dragOffset={cardDragOffset}
                onDragStart={onDragStart}
                onResizeStart={onResizeStart}
                onKeyDown={onKeyDown}
                onConfigure={setConfigWidgetId}
                onFullscreen={handleFullscreen}
                executeWidgetQuery={executeWidgetQuery}
              />
            );
          })}

          {/* Empty State */}
          {widgets.length === 0 && (
            <div className="text-text-muted border-border bg-bg-base flex min-h-[200px] flex-col items-center justify-center gap-3 rounded border border-dashed p-6 text-center text-xs">
              <div className="text-text-secondary font-semibold">Dashboard is empty</div>
              <div>
                Click the <b>+ Add Widget</b> button in the header toolbar to add chart widgets.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Configure Widget Drawer ──────────────────────────────── */}
      {configWidgetId && configWidget && (
        <WidgetConfigDrawer
          // A fresh drawer per widget: its form state must not carry over from the previous one.
          key={configWidget.id}
          widget={configWidget}
          theme={computedTheme}
          dialect={configs.find(c => c.id === configWidget.connectionId)?.dialect || 'mysql'}
          startingSource={startingSource(doc)}
          onSave={config => {
            const { updateWidgetConfig, setWidgetRunning } = useDashboardStore.getState();
            // What still runs is what the widget asked for before, and would replace the rows of the preview.
            if (runnerRef.current?.cancel(configWidget.id)) {
              setWidgetRunning(tabId, configWidget.id, false);
            }
            updateWidgetConfig(tabId, configWidget.id, config);
            // A source chosen without a preview has nothing to show yet.
            if (config.source && !config.output && !config.error) {
              void executeWidgetQuery({ ...configWidget, ...config });
            }
          }}
          onClose={() => setConfigWidgetId(null)}
          dashboardVariables={doc?.variables || []}
          onSaveDashboardVariables={updated =>
            useDashboardStore.getState().setDashboardVariables(tabId, updated)
          }
          dashboardTimeRange={effectiveTimeRange({}, doc)}
          dashboardRefreshInterval={doc.refreshInterval ?? 'off'}
          dashboardTimezone={doc.metadata?.timezone || 'local'}
        />
      )}

      {/* ── Fullscreen Dialog ────────────────────────────────────── */}
      <WidgetFullscreen
        widget={fullscreenWidget}
        theme={computedTheme}
        onClose={() => setFullscreenWidgetId(null)}
        onRefresh={
          fullscreenWidget
            ? () => {
                executeWidgetQuery(fullscreenWidget);
              }
            : undefined
        }
      />
    </div>
  );
}
