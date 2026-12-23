import { memo } from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import {
  SlidersHorizontal,
  RefreshCw,
  Trash2,
  Copy,
  MoreVertical,
  Maximize2,
  Download
} from 'lucide-react';
import { Button, Combobox, LogoLoader } from '@host/renderer/ui';
import type { DashboardWidget } from '@shared/types/query.types';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { confirmHostDialog } from '@host/renderer/uiState';
import { detectWidgetType } from '@ext/dashboard/renderer/utils/dashboard';
import { exportWidgetData, getWidgetExportState } from './utils/widgetExport';
import { ChartRenderer } from './ChartRenderer';

export interface WidgetCardProps {
  widget: DashboardWidget;
  tabId: string;
  isEditMode: boolean;
  isStacked?: boolean;
  theme: 'dark' | 'light';
  rowHeight: number;
  layout?: { x: number; y: number; w: number; h: number } | null;
  dragOffset?: { x: number; y: number; kind: 'drag' | 'resize' } | null;
  onDragStart: (e: React.MouseEvent, widget: DashboardWidget) => void;
  onResizeStart: (e: React.MouseEvent, widget: DashboardWidget) => void;
  onKeyDown: (e: React.KeyboardEvent, widget: DashboardWidget) => void;
  onConfigure: (widgetId: string) => void;
  onFullscreen: (widgetId: string) => void;
  executeWidgetQuery: (widget: DashboardWidget) => Promise<void>;
}

export const WidgetCard = memo(function WidgetCard({
  widget,
  tabId,
  isEditMode,
  isStacked = false,
  theme,
  rowHeight,
  layout,
  dragOffset,
  onDragStart,
  onResizeStart,
  onKeyDown,
  onConfigure,
  onFullscreen,
  executeWidgetQuery
}: WidgetCardProps) {
  const isDragging = dragOffset?.kind === 'drag';
  const isResizing = dragOffset?.kind === 'resize';

  const box = layout ?? widget;
  const exportState = getWidgetExportState(widget);

  let wLeft = `${(box.x / 12) * 100}%`;
  let wTop = `${box.y * rowHeight}px`;
  let wWidth = `${(box.w / 12) * 100}%`;
  let wHeight = `${box.h * rowHeight}px`;

  if (isStacked) {
    wLeft = 'auto';
    wTop = 'auto';
    wWidth = '100%';
  } else if (isDragging && dragOffset) {
    wLeft = `calc(${(widget.x / 12) * 100}% + ${dragOffset.x}px)`;
    wTop = `${widget.y * rowHeight + dragOffset.y}px`;
  } else if (isResizing && dragOffset) {
    wWidth = `calc(${(widget.w / 12) * 100}% + ${dragOffset.x}px)`;
    wHeight = `${widget.h * rowHeight + dragOffset.y}px`;
  }

  return (
    <div
      className={`bg-bg-panel border-border box-border flex flex-col overflow-hidden rounded-md border ${
        isStacked ? 'relative w-full' : 'absolute'
      } ${
        !isDragging && !isResizing && !isStacked
          ? 'transition-[left,top,width,height] duration-150 ease-out'
          : ''
      } ${isDragging || isResizing ? 'z-100 opacity-85' : ''}`}
      style={{
        left: isStacked ? undefined : wLeft,
        top: isStacked ? undefined : wTop,
        width: isStacked ? '100%' : wWidth,
        height: wHeight,
        zIndex: isDragging || isResizing ? 100 : 10
      }}
    >
      {/* Widget Header */}
      <div className="bg-bg-surface border-border flex items-center justify-between border-b px-3 py-1.5 select-none">
        <div
          role={isEditMode ? 'button' : undefined}
          tabIndex={isEditMode ? 0 : -1}
          aria-roledescription={isEditMode ? 'draggable widget' : undefined}
          aria-label={
            isEditMode
              ? `Move ${widget.title || 'Untitled Chart'}. Arrow keys move, Shift plus arrow keys resize.`
              : undefined
          }
          className="text-text-secondary focus-visible:bg-bg-hover mr-2 flex-1 overflow-hidden rounded px-1 text-[11px] font-semibold text-ellipsis whitespace-nowrap"
          onMouseDown={e => onDragStart(e, widget)}
          onKeyDown={e => onKeyDown(e, widget)}
          style={{
            cursor: isEditMode ? 'grab' : 'default'
          }}
        >
          {widget.title || 'Untitled Chart'}
          {widget.type === 'auto' && widget.output && (
            <span style={{ fontSize: 9, opacity: 0.7, marginLeft: 6, fontWeight: 'normal' }}>
              ({detectWidgetType(widget.output)})
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {widget.timeRange && (
            <span
              className="bg-bg-base text-text-muted border-border rounded border px-1.5 py-0.5 text-[9px] font-normal"
              title="This widget does not follow the dashboard time range. Reset overrides in the toolbar to follow it."
            >
              custom range
            </span>
          )}
          {widget.refreshInterval && (
            <span
              className="bg-bg-base text-text-muted border-border rounded border px-1.5 py-0.5 text-[9px] font-normal"
              title="This widget does not follow the dashboard refresh interval. Reset overrides in the toolbar to follow it."
            >
              custom refresh
            </span>
          )}
          {widget.output?.truncated && (
            <span
              className="bg-bg-base text-text-muted border-border rounded border px-1.5 py-0.5 text-[9px] font-normal"
              title={`Showing the first ${widget.output.rows.length.toLocaleString()} rows. The database stopped reading at the row limit, so there are more.`}
            >
              first {widget.output.rows.length.toLocaleString()} rows (more available)
            </span>
          )}
          {widget.lastRunAt && (
            <span
              className="text-text-muted text-[10px]"
              title={new Date(widget.lastRunAt).toLocaleString()}
            >
              updated {new Date(widget.lastRunAt).toLocaleTimeString()}
            </span>
          )}
          {widget.isRunning && <LogoLoader size={12} speed="fast" className="mr-0.5 shrink-0" />}
          <BaseMenu.Root>
            <BaseMenu.Trigger
              nativeButton={false}
              render={<div />}
              className="outline-none"
              onClick={e => e.stopPropagation()}
            >
              <Button
                variant="icon"
                size="sm"
                className="h-5! w-5!"
                title="Widget options"
                icon={<MoreVertical size={13} />}
              />
            </BaseMenu.Trigger>
            <BaseMenu.Portal>
              <BaseMenu.Positioner side="bottom" align="end" sideOffset={4} className="z-9999">
                <BaseMenu.Popup className="bg-bg-elevated border-border animate-fade-in flex min-w-[140px] flex-col rounded-md border py-1 font-sans text-xs shadow-lg outline-none">
                  <BaseMenu.Item
                    render={<div />}
                    className="data-highlighted:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                    onClick={() => executeWidgetQuery(widget)}
                  >
                    <RefreshCw size={13} className="text-text-muted shrink-0" />
                    <span>Refresh</span>
                  </BaseMenu.Item>

                  <BaseMenu.Item
                    render={<div />}
                    className="data-highlighted:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                    onClick={() => onFullscreen(widget.id)}
                  >
                    <Maximize2 size={13} className="text-text-muted shrink-0" />
                    <span>View full screen</span>
                  </BaseMenu.Item>

                  <BaseMenu.SubmenuRoot
                    onOpenChange={(open, eventDetails) => {
                      if (!open && eventDetails.reason === 'focus-out') {
                        eventDetails.cancel();
                      }
                    }}
                  >
                    <BaseMenu.SubmenuTrigger
                      render={<div />}
                      disabled={exportState.disabled}
                      title={exportState.tooltip}
                      delay={0}
                      closeDelay={300}
                      className={`data-highlighted:bg-bg-hover data-popup-open:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none ${
                        exportState.disabled
                          ? 'text-text-muted cursor-not-allowed opacity-40 hover:bg-transparent data-highlighted:bg-transparent'
                          : ''
                      }`}
                    >
                      <Download size={13} className="text-text-muted shrink-0" />
                      <span className="flex-1">Export data</span>
                      <span className="text-text-muted ml-auto text-[10px]">▶</span>
                    </BaseMenu.SubmenuTrigger>
                    <BaseMenu.Portal>
                      <BaseMenu.Positioner
                        side="right"
                        align="start"
                        sideOffset={0}
                        className="z-99999"
                      >
                        <BaseMenu.Popup className="bg-bg-elevated border-border animate-fade-in flex min-w-[140px] flex-col rounded-md border py-1 font-sans text-xs shadow-lg outline-none">
                          <BaseMenu.Item
                            render={<div />}
                            className="data-highlighted:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                            onClick={() => exportWidgetData(widget, 'csv')}
                          >
                            <span>CSV</span>
                          </BaseMenu.Item>
                          <BaseMenu.Item
                            render={<div />}
                            className="data-highlighted:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                            onClick={() => exportWidgetData(widget, 'json')}
                          >
                            <span>JSON</span>
                          </BaseMenu.Item>
                          <BaseMenu.Item
                            render={<div />}
                            className="data-highlighted:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                            onClick={() => exportWidgetData(widget, 'tsv')}
                          >
                            <span>Copy as TSV</span>
                          </BaseMenu.Item>
                        </BaseMenu.Popup>
                      </BaseMenu.Positioner>
                    </BaseMenu.Portal>
                  </BaseMenu.SubmenuRoot>

                  {isEditMode && (
                    <>
                      <BaseMenu.Item
                        render={<div />}
                        className="data-highlighted:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                        onClick={() => onConfigure(widget.id)}
                      >
                        <SlidersHorizontal size={13} className="text-text-muted shrink-0" />
                        <span>Configure</span>
                      </BaseMenu.Item>

                      <BaseMenu.Item
                        render={<div />}
                        className="data-highlighted:bg-bg-hover hover:bg-bg-hover text-text-primary flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                        onClick={() =>
                          useDashboardStore.getState().duplicateWidget(tabId, widget.id)
                        }
                      >
                        <Copy size={13} className="text-text-muted shrink-0" />
                        <span>Duplicate</span>
                      </BaseMenu.Item>

                      <div className="bg-border-subtle my-1 h-px" />

                      <BaseMenu.Item
                        render={<div />}
                        className="data-highlighted:bg-error-muted hover:bg-error-muted text-error flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors outline-none select-none"
                        onClick={async () => {
                          const ok = await confirmHostDialog({
                            title: 'Delete Widget',
                            message: `Delete "${widget.title || 'Untitled Chart'}"? This cannot be undone.`,
                            confirmText: 'Delete',
                            cancelText: 'Cancel',
                            isDangerous: true
                          });
                          if (ok) {
                            useDashboardStore.getState().deleteWidget(tabId, widget.id);
                          }
                        }}
                      >
                        <Trash2 size={13} className="shrink-0" />
                        <span>Delete</span>
                      </BaseMenu.Item>
                    </>
                  )}
                </BaseMenu.Popup>
              </BaseMenu.Positioner>
            </BaseMenu.Portal>
          </BaseMenu.Root>
        </div>
      </div>

      {/* Inline Local Variables Row */}
      {widget.variables && widget.variables.length > 0 && (
        <div className="bg-bg-base border-border flex flex-wrap items-center gap-2 border-b p-1 px-2">
          {widget.variables.map(v => (
            <div key={v.name} className="flex items-center gap-1">
              <span className="text-text-muted text-[10px] font-medium">${v.name}:</span>
              <Combobox
                options={v.options.map(opt => ({ value: opt, label: opt }))}
                value={String(Array.isArray(v.value) ? v.value[0] || '' : v.value || '')}
                onChange={val => {
                  useDashboardStore
                    .getState()
                    .updateWidgetVariableValue(tabId, widget.id, v.name, val);
                  executeWidgetQuery({
                    ...widget,
                    variables: widget.variables?.map(x =>
                      x.name === v.name ? { ...x, value: val } : x
                    )
                  });
                }}
              />
            </div>
          ))}
        </div>
      )}

      {/* Widget Body */}
      <div className="relative flex-1 overflow-hidden p-2">
        {widget.error ? (
          <div className="text-error bg-error/5 border-border m-2 h-[calc(100%-16px)] overflow-auto rounded border p-2 font-mono text-[10px]">
            {widget.error}
          </div>
        ) : (
          <ChartRenderer widget={widget} theme={theme} isRunning={widget.isRunning} />
        )}
      </div>

      {/* Resizer Handle */}
      {isEditMode && (
        <div
          className="absolute right-0 bottom-0 z-10 m-0.5 h-3 w-3 cursor-se-resize bg-[linear-gradient(135deg,transparent_40%,var(--color-text-muted)_40%,var(--color-text-muted)_60%,transparent_60%,transparent_80%,var(--color-text-muted)_80%)] bg-size-[8px_8px] bg-position-[bottom_right] bg-no-repeat opacity-60 transition-opacity duration-150 hover:opacity-100"
          onMouseDown={e => onResizeStart(e, widget)}
        />
      )}
    </div>
  );
});
