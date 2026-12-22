import type { DashboardWidget } from '@shared/types/query.types';
import { Dialog, Button } from '@host/renderer/ui';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import type { ReactElement } from 'react';
import { RefreshCw, Download } from 'lucide-react';
import { ChartRenderer } from './ChartRenderer';
import { exportWidgetData, getWidgetExportState } from './utils/widgetExport';

export interface WidgetFullscreenProps {
  widget: DashboardWidget | undefined;
  theme: 'dark' | 'light';
  onClose: () => void;
  onRefresh?: () => void;
}

export function WidgetFullscreen({
  widget,
  theme,
  onClose,
  onRefresh
}: WidgetFullscreenProps): ReactElement | null {
  if (!widget) {
    return null;
  }

  const rowsCount = widget.output?.rows?.length ?? 0;
  const hasFooter = Boolean(widget.lastRunAt || widget.output?.truncated);
  const exportState = getWidgetExportState(widget);

  const headerRight = (
    <div className="flex items-center gap-2">
      <BaseMenu.Root>
        <BaseMenu.Trigger
          disabled={exportState.disabled}
          render={
            <Button
              variant="secondary"
              size="sm"
              icon={<Download size={13} />}
              disabled={exportState.disabled}
              title={exportState.tooltip}
            >
              Export data
            </Button>
          }
        />
        <BaseMenu.Portal>
          <BaseMenu.Positioner side="bottom" align="end" sideOffset={4} className="z-9999">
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
      </BaseMenu.Root>

      {onRefresh && (
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw size={13} className={widget.isRunning ? 'animate-spin' : ''} />}
          disabled={widget.isRunning}
          onClick={onRefresh}
        >
          Refresh
        </Button>
      )}
    </div>
  );

  return (
    <Dialog
      isOpen={true}
      onClose={onClose}
      title={widget.title || 'Untitled Chart'}
      size="xl"
      style={{ width: '94vw', maxWidth: '94vw', height: '90vh' }}
      closeOnOverlayClick={true}
      headerRight={headerRight}
    >
      <div className="relative min-h-0 flex-1 overflow-hidden p-2">
        {widget.error ? (
          <div className="text-error bg-error/5 border-border m-2 h-[calc(100%-16px)] overflow-auto rounded border p-2 font-mono text-[10px]">
            {widget.error}
          </div>
        ) : (
          <ChartRenderer widget={widget} theme={theme} isRunning={widget.isRunning} />
        )}
      </div>

      {hasFooter && (
        <Dialog.Footer className="text-text-muted border-border bg-bg-surface flex shrink-0 items-center justify-between border-t px-3 py-1.5 text-[10px]">
          <div className="flex items-center gap-2">
            {widget.output?.truncated && (
              <span
                className="bg-bg-base text-text-muted border-border rounded border px-1.5 py-0.5 text-[9px] font-normal"
                title={`Showing the first ${rowsCount.toLocaleString()} rows. The database stopped reading at the row limit, so there are more.`}
              >
                first {rowsCount.toLocaleString()} rows (more available)
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {widget.lastRunAt && (
              <span
                className="text-text-muted text-[10px]"
                title={new Date(widget.lastRunAt).toLocaleString()}
              >
                updated {new Date(widget.lastRunAt).toLocaleTimeString()}
              </span>
            )}
          </div>
        </Dialog.Footer>
      )}
    </Dialog>
  );
}
