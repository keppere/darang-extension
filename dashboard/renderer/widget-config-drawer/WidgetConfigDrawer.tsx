import { lazy, Suspense } from 'react';
import { BarChart2 } from 'lucide-react';
import type { DashboardWidget, DashboardVariable } from '@shared/types/query.types';
import type { DialectId } from '@shared/types/connection.types';
import { ChartRenderer } from '../renderers';
import { QUERY_MODE_EDITORS, QUERY_MODE_LABELS } from '@ext/dashboard/renderer/utils/queryModeText';
import { detectWidgetType } from '@ext/dashboard/renderer/utils/dashboard';
import { RunButton, LogoLoader, TabDrawer } from '@host/renderer/ui';
import { SetupTab } from './SetupTab';
import { CustomizeTab } from './CustomizeTab';
import { VariablesPopover } from './VariablesPopover';
import { TIME_RANGE_OPTIONS, REFRESH_INTERVAL_OPTIONS } from '../dashboardOptions';
import type { DataSource } from '../widgetSource';
import { useWidgetDraft } from './useWidgetDraft';
import { useHostScopedConnectionsKeeping } from '@host/renderer/query';
import { rowCountText } from '@ext/dashboard/renderer/utils/formatNumber';
import { WidgetSourceEditor } from '@host/renderer/widgetSources';

// Monaco is an async host module: only the editor waits for it, the drawer doesn't.
const SqlEditor = lazy(() =>
  import('@host/renderer/sqlEditor').then(m => ({ default: m.SqlEditor }))
);

interface Props {
  widget: DashboardWidget;
  theme: 'dark' | 'light';
  dialect?: DialectId;
  onSave: (config: Partial<DashboardWidget>) => void;
  onClose: () => void;
  /** Dashboard-level template variables (shared across every widget on this dashboard) */
  dashboardVariables?: DashboardVariable[];
  onSaveDashboardVariables?: (variables: DashboardVariable[]) => void;
  /** Where a variable starts when it becomes a query. */
  startingSource: DataSource;
  dashboardTimeRange?: string;
  dashboardRefreshInterval?: string;
  dashboardTimezone?: string;
}

const UNIT_OPTIONS = [
  { value: 'none', label: 'None (Raw Number)' },
  { value: 'short', label: 'Short (K, M, B)' },
  { value: 'percent', label: 'Percent (0-100%)' },
  { value: 'bytes', label: 'Bytes (B, KB, MB, GB, TB)' },
  { value: 'ms', label: 'Milliseconds (ms, s, min)' },
  { value: 's', label: 'Seconds (s, min, h)' },
  { value: 'usd', label: 'US Dollars ($)' },
  { value: 'eur', label: 'Euros (€)' },
  { value: 'ops', label: 'Operations/sec (ops/s)' }
];

const COLOR_PALETTES = [
  { value: 'default', label: 'Default Palette' },
  { value: 'sunset', label: 'Sunset Warm' },
  { value: 'ocean', label: 'Ocean Blue' },
  { value: 'forest', label: 'Forest Green' },
  { value: 'mono', label: 'Monochrome Gray' }
];

export function WidgetConfigDrawer(props: Props) {
  const {
    widget,
    theme,
    startingSource,
    dashboardVariables = [],
    onSaveDashboardVariables,
    dashboardTimeRange,
    dashboardRefreshInterval,
    dashboardTimezone
  } = props;

  const draft = useWidgetDraft(props);
  const { sandboxPaneRef, editorRef } = draft;
  const offeredConfigs = useHostScopedConnectionsKeeping(draft.connectionId);

  return (
    <TabDrawer isOpen={true} onClose={draft.handleRequestClose} initialWidth={1000} minWidth={600}>
      <TabDrawer.Header
        icon={<BarChart2 size={14} />}
        title={draft.title || widget.title || 'Configure Widget'}
        onClose={draft.handleRequestClose}
      />

      <TabDrawer.Body className="flex flex-row overflow-hidden">
        {/* Left Workspace Pane: SQL Editor + Chart Preview */}
        <div className="border-border flex flex-3 flex-col overflow-hidden border-r">
          {/* SQL Editor header — --header-height, shared with every chrome header */}
          <div className="bg-bg-panel border-border flex h-(--header-height) shrink-0 items-center justify-between border-b px-4 select-none">
            <span className="text-text-secondary text-xs font-semibold">
              {draft.widgetSource
                ? 'Source'
                : `${QUERY_MODE_LABELS[draft.queryMode ?? 'sql']} Target`}{' '}
              &amp; Visualization Sandbox
            </span>
            <div className="flex items-center gap-2">
              <VariablesPopover
                variables={dashboardVariables}
                onSave={onSaveDashboardVariables ?? (() => {})}
                startingSource={startingSource}
              />
              <RunButton
                connectionId={draft.connectionId}
                onClick={draft.handleRunQuery}
                loading={draft.isRunning}
                title={draft.widgetSource ? 'Read the rows' : 'Run query (Ctrl+Enter)'}
              />
            </div>
          </div>

          {/* Resizable region: SQL editor + Output Preview, split by drag handle below */}
          <div ref={sandboxPaneRef} className="flex flex-1 flex-col overflow-hidden">
            <div
              className="border-border relative overflow-hidden border-b"
              style={{ height: `${draft.editorPanePct}%` }}
            >
              {draft.widgetSource ? (
                <div className="bg-bg-base h-full overflow-auto p-4">
                  <WidgetSourceEditor
                    // Two sources may share an editor, and its state is about one of them.
                    key={draft.widgetSource.kind}
                    kind={draft.widgetSource.kind}
                    config={draft.widgetSource.config}
                    onConfigChange={config =>
                      draft.widgetSource &&
                      draft.setWidgetSource({ kind: draft.widgetSource.kind, config })
                    }
                  />
                </div>
              ) : (
                <Suspense fallback={<LogoLoader size={24} />}>
                  <SqlEditor
                    editorRef={editorRef}
                    value={draft.sql}
                    onChange={draft.setSql}
                    connectionId={draft.connectionId}
                    database={draft.database}
                    theme={theme}
                    onRun={draft.handleRunQuery}
                    language={QUERY_MODE_EDITORS[draft.queryMode ?? 'sql'].language}
                    placeholder={QUERY_MODE_EDITORS[draft.queryMode ?? 'sql'].placeholder}
                  />
                </Suspense>
              )}
            </div>

            {/* Drag handle between SQL editor and Output Preview */}
            <div
              className="hover:bg-accent z-20 my-[-2px] h-[4px] shrink-0 cursor-row-resize bg-transparent transition-colors delay-150 duration-200"
              onMouseDown={draft.handleSandboxResizeMouseDown}
            />

            {/* Bottom Preview Pane */}
            <div
              className="bg-bg-surface border-border flex flex-col overflow-hidden border-t"
              style={{ height: `${100 - draft.editorPanePct}%` }}
            >
              <div className="bg-bg-panel border-border text-text-muted border-b px-4 py-2 text-[11px] font-semibold uppercase">
                <div className="flex items-center justify-between">
                  <span>Output Preview</span>
                  {draft.previewOutput && (
                    <div className="text-text-muted flex items-center gap-2 text-[11px]">
                      {draft.type === 'auto' && (
                        <>
                          <span className="text-accent font-semibold">
                            Auto: {detectWidgetType(draft.previewOutput)}
                          </span>
                          <span>·</span>
                        </>
                      )}
                      <span>
                        {draft.previewOutput.truncated
                          ? `first ${rowCountText(draft.previewOutput.rows.length)} (more available)`
                          : rowCountText(draft.previewOutput.rows.length)}
                      </span>
                      <span>·</span>
                      <span>{draft.previewOutput.executionTimeMs}ms</span>
                    </div>
                  )}
                </div>
              </div>
              <div className="relative flex-1 overflow-hidden">
                {draft.isRunning && (
                  <div className="text-text-muted flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-xs">
                    <LogoLoader size={24} />
                    <div className="mt-2">
                      {draft.widgetSource
                        ? 'Reading the rows…'
                        : `Running ${QUERY_MODE_LABELS[draft.queryMode ?? 'sql']} query…`}
                    </div>
                  </div>
                )}
                {draft.runError && (
                  <div className="text-error bg-error/10 border-error/30 m-3 max-h-full overflow-auto rounded border p-3 font-mono text-xs">
                    {draft.runError}
                  </div>
                )}
                {!draft.isRunning && !draft.runError && (
                  <ChartRenderer widget={draft.tempWidget} theme={theme} />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right Sidebar: Chart Editor Panel */}
        <div
          className="bg-bg-surface flex w-[340px] shrink-0 flex-col overflow-hidden"
          data-panel="chart-editor"
        >
          {/* Primary tabs — same --header-height as the editor header above */}
          <div className="bg-bg-surface border-border flex h-(--header-height) shrink-0 border-b text-xs font-semibold select-none">
            <button
              type="button"
              onClick={() => draft.setMainTab('setup')}
              className={`flex-1 border-b-2 text-center transition-colors ${
                draft.mainTab === 'setup'
                  ? 'border-accent text-accent bg-bg-base/30'
                  : 'text-text-muted hover:text-text-primary border-transparent'
              }`}
            >
              Setup
            </button>

            <button
              type="button"
              onClick={() => draft.setMainTab('customize')}
              className={`flex-1 border-b-2 text-center transition-colors ${
                draft.mainTab === 'customize'
                  ? 'border-accent text-accent bg-bg-base/30'
                  : 'text-text-muted hover:text-text-primary border-transparent'
              }`}
            >
              Customize
            </button>
          </div>

          {/* Main Tab Content */}
          <div className="bg-bg-base flex-1 overflow-y-auto">
            {draft.mainTab === 'setup' && (
              <SetupTab
                type={draft.type}
                setType={draft.setType}
                output={draft.previewOutput || widget.output}
                connectionId={draft.connectionId}
                database={draft.database}
                setSource={draft.setSource}
                configs={offeredConfigs}
                xAxisColumn={draft.xAxisColumn}
                setXAxisColumn={draft.setXAxisColumn}
                yAxisColumns={draft.yAxisColumns}
                setYAxisColumns={draft.setYAxisColumns}
                labelColumn={draft.labelColumn}
                setLabelColumn={draft.setLabelColumn}
                valueColumn={draft.valueColumn}
                setValueColumn={draft.setValueColumn}
                availableColumns={draft.availableColumns}
                options={draft.options}
                setOptions={draft.setOptions}
                timeRange={draft.timeRange}
                setTimeRange={draft.setTimeRange}
                refreshInterval={draft.refreshInterval}
                setRefreshInterval={draft.setRefreshInterval}
                transformations={draft.transformations}
                setTransformations={draft.setTransformations}
                timeRangeOptions={TIME_RANGE_OPTIONS}
                refreshOptions={REFRESH_INTERVAL_OPTIONS}
                dashboardTimeRange={dashboardTimeRange}
                dashboardRefreshInterval={dashboardRefreshInterval}
                dashboardTimezone={dashboardTimezone}
                maxRows={draft.maxRows}
                setMaxRows={draft.setMaxRows}
                queryMode={draft.queryMode}
                setQueryMode={draft.setQueryMode}
                offersQueryModes={draft.offersQueryModes}
                widgetSource={draft.widgetSource}
                setWidgetSource={draft.setWidgetSource}
              />
            )}

            {draft.mainTab === 'customize' && (
              <CustomizeTab
                type={draft.type}
                output={draft.previewOutput || widget.output}
                title={draft.title}
                setTitle={draft.setTitle}
                options={draft.options}
                setOptions={draft.setOptions}
                openAccordions={draft.openAccordions}
                toggleAccordion={draft.toggleAccordion}
                unit={draft.unit}
                setUnit={draft.setUnit}
                decimals={draft.decimals}
                setDecimals={draft.setDecimals}
                minBound={draft.minBound}
                setMinBound={draft.setMinBound}
                maxBound={draft.maxBound}
                setMaxBound={draft.setMaxBound}
                thresholdMode={draft.thresholdMode}
                setThresholdMode={draft.setThresholdMode}
                thresholdSteps={draft.thresholdSteps}
                setThresholdSteps={draft.setThresholdSteps}
                mappings={draft.mappings}
                setMappings={draft.setMappings}
                legendShow={draft.legendShow}
                setLegendShow={draft.setLegendShow}
                legendMode={draft.legendMode}
                setLegendMode={draft.setLegendMode}
                legendPlacement={draft.legendPlacement}
                setLegendPlacement={draft.setLegendPlacement}
                legendCalcs={draft.legendCalcs}
                setLegendCalcs={draft.setLegendCalcs}
                xAxisColumn={draft.xAxisColumn}
                setXAxisColumn={draft.setXAxisColumn}
                availableColumns={draft.availableColumns}
                unitOptions={UNIT_OPTIONS}
                colorPalettes={COLOR_PALETTES}
                seriesColorKeys={draft.seriesColorKeys}
              />
            )}
          </div>
        </div>
      </TabDrawer.Body>
    </TabDrawer>
  );
}
