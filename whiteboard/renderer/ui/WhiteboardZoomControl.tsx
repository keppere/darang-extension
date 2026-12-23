import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, Tooltip } from '@host/renderer/ui';
import { formatShortcut } from '@ext/whiteboard/renderer/actions/shortcuts';
import type { CanvasSize, ViewportState } from '@ext/whiteboard/renderer/core/editorContext';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  resetZoomAtCenter,
  zoomToFitBounds,
  zoomViewportByFactor
} from '@ext/whiteboard/renderer/core/viewport';
import { getSceneContentBounds } from './viewportFit';

const ZOOM_STEP_FACTOR = 1.25;

export interface WhiteboardZoomControlProps {
  session: WhiteboardSession;
  viewport: ViewportState;
  canvasSize: CanvasSize;
  elementsCount: number;
  allowNavigation: boolean;
  onFocusCanvas?: () => void;
}

/** Bottom-left canvas zoom controls (-, percentage reset to 100%, +, fit). */
export function WhiteboardZoomControl({
  session,
  viewport,
  canvasSize,
  elementsCount,
  allowNavigation,
  onFocusCanvas
}: WhiteboardZoomControlProps) {
  if (!allowNavigation) return null;

  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const center = { x: canvasSize.width / 2, y: canvasSize.height / 2 };
  const zoomPercent = Math.round(viewport.zoom * 100);
  const atMin = viewport.zoom <= MIN_ZOOM + 0.001;
  const atMax = viewport.zoom >= MAX_ZOOM - 0.001;

  const handleZoomOut = (): void => {
    session.setViewport(zoomViewportByFactor(viewport, 1 / ZOOM_STEP_FACTOR, center));
  };

  const handleZoomIn = (): void => {
    session.setViewport(zoomViewportByFactor(viewport, ZOOM_STEP_FACTOR, center));
  };

  const handleReset = (): void => {
    session.setViewport(resetZoomAtCenter(viewport, canvasSize));
  };

  const handleFit = (): void => {
    const bounds = getSceneContentBounds(session.getElements(), session.elements);
    if (!bounds) return;
    session.setViewport(zoomToFitBounds(bounds, canvasSize, { maxZoom: 1 }));
  };

  return (
    <div
      data-testid="whiteboard-zoom-control"
      className="bg-bg-elevated border-border pointer-events-auto flex items-center gap-0.5 rounded-md border p-0.5 shadow-lg"
    >
      <Tooltip content="Zoom out" side="top">
        <span className="inline-flex">
          <Button
            type="button"
            variant="icon"
            size="sm"
            className="h-7! w-7!"
            disabled={atMin}
            aria-label="Zoom out"
            data-testid="wb-zoom-out"
            icon={<ZoomOut size={14} />}
            onClick={event => {
              handleZoomOut();
              if (event.detail > 0) onFocusCanvas?.();
            }}
          />
        </span>
      </Tooltip>

      <Tooltip content={`Reset zoom (${formatShortcut('Mod+0', isMac)})`} side="top">
        <span className="inline-flex">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7! min-w-12 px-1.5! text-xs tabular-nums"
            aria-label="Reset zoom to 100%"
            data-testid="wb-zoom-reset"
            onClick={event => {
              handleReset();
              if (event.detail > 0) onFocusCanvas?.();
            }}
          >
            {zoomPercent}%
          </Button>
        </span>
      </Tooltip>

      <Tooltip content="Zoom in" side="top">
        <span className="inline-flex">
          <Button
            type="button"
            variant="icon"
            size="sm"
            className="h-7! w-7!"
            disabled={atMax}
            aria-label="Zoom in"
            data-testid="wb-zoom-in"
            icon={<ZoomIn size={14} />}
            onClick={event => {
              handleZoomIn();
              if (event.detail > 0) onFocusCanvas?.();
            }}
          />
        </span>
      </Tooltip>

      <Tooltip content={`Zoom to fit (${formatShortcut('Shift+1', isMac)})`} side="top">
        <span className="inline-flex">
          <Button
            type="button"
            variant="icon"
            size="sm"
            className="h-7! w-7!"
            disabled={elementsCount === 0}
            aria-label="Zoom to fit"
            data-testid="wb-zoom-fit"
            icon={<Maximize2 size={14} />}
            onClick={event => {
              handleFit();
              if (event.detail > 0) onFocusCanvas?.();
            }}
          />
        </span>
      </Tooltip>
    </div>
  );
}
