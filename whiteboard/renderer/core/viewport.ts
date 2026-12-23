import type { CanvasSize, ViewportState } from './editorContext';
import type { Bounds, Point } from './geometry';

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 20;

export const DEFAULT_VIEWPORT: ViewportState = {
  scrollX: 0,
  scrollY: 0,
  zoom: 1
};

export interface ZoomFitOptions {
  padding?: number;
  minZoom?: number;
  maxZoom?: number;
}

/** Clamp zoom factor to the supported `[0.1, 20]` (10% - 2000%) range. */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Convert screen coordinates (CSS px relative to canvas top-left) into scene coordinates. */
export function screenToScene(screenPoint: Point, viewport: ViewportState): Point {
  return {
    x: screenPoint.x / viewport.zoom - viewport.scrollX,
    y: screenPoint.y / viewport.zoom - viewport.scrollY
  };
}

/** Convert scene coordinates into screen coordinates (CSS px relative to canvas top-left). */
export function sceneToScreen(scenePoint: Point, viewport: ViewportState): Point {
  return {
    x: (scenePoint.x + viewport.scrollX) * viewport.zoom,
    y: (scenePoint.y + viewport.scrollY) * viewport.zoom
  };
}

/** Visible scene-space rectangle covered by `canvasSize`, expanded by `scenePadding` on each side. */
export function getVisibleSceneBounds(
  viewport: ViewportState,
  canvasSize: CanvasSize,
  scenePadding = 0
): Bounds {
  const topLeft = screenToScene({ x: 0, y: 0 }, viewport);
  const width = canvasSize.width / viewport.zoom;
  const height = canvasSize.height / viewport.zoom;
  return {
    x: topLeft.x - scenePadding,
    y: topLeft.y - scenePadding,
    width: Math.max(0, width + scenePadding * 2),
    height: Math.max(0, height + scenePadding * 2)
  };
}

/**
 * Translate the viewport by a screen-space delta (positive dx/dy moves content right/down,
 * matching pointer dragging with the hand tool).
 */
export function panViewport(
  viewport: ViewportState,
  deltaScreenX: number,
  deltaScreenY: number
): ViewportState {
  if (deltaScreenX === 0 && deltaScreenY === 0) return viewport;
  return {
    ...viewport,
    scrollX: viewport.scrollX + deltaScreenX / viewport.zoom,
    scrollY: viewport.scrollY + deltaScreenY / viewport.zoom
  };
}

/** Zoom to `nextZoom` while keeping the scene point under `screenAnchor` stationary. */
export function zoomViewportAtPoint(
  viewport: ViewportState,
  nextZoom: number,
  screenAnchor: Point
): ViewportState {
  const zoom = clampZoom(nextZoom);
  const sceneBefore = screenToScene(screenAnchor, viewport);
  return {
    scrollX: screenAnchor.x / zoom - sceneBefore.x,
    scrollY: screenAnchor.y / zoom - sceneBefore.y,
    zoom
  };
}

/** Multiply zoom by `factor` while keeping the scene point under `screenAnchor` stationary. */
export function zoomViewportByFactor(
  viewport: ViewportState,
  factor: number,
  screenAnchor: Point
): ViewportState {
  if (!Number.isFinite(factor) || factor <= 0) return viewport;
  return zoomViewportAtPoint(viewport, viewport.zoom * factor, screenAnchor);
}

/** Reset zoom to 100% around the centre of `canvasSize`. */
export function resetZoomAtCenter(viewport: ViewportState, canvasSize: CanvasSize): ViewportState {
  return zoomViewportAtPoint(viewport, 1, {
    x: canvasSize.width / 2,
    y: canvasSize.height / 2
  });
}

/** Compute a viewport that centres `bounds` inside `canvasSize` with optional padding and zoom caps. */
export function zoomToFitBounds(
  bounds: Bounds,
  canvasSize: CanvasSize,
  options: ZoomFitOptions = {}
): ViewportState {
  const padding = options.padding ?? 48;
  const minZoom = Math.max(MIN_ZOOM, options.minZoom ?? MIN_ZOOM);
  const maxZoom = Math.min(MAX_ZOOM, options.maxZoom ?? 1);

  if (canvasSize.width <= 0 || canvasSize.height <= 0) {
    return DEFAULT_VIEWPORT;
  }

  const availW = Math.max(1, canvasSize.width - padding * 2);
  const availH = Math.max(1, canvasSize.height - padding * 2);
  const rawZoom =
    bounds.width <= 0 && bounds.height <= 0
      ? 1
      : Math.min(
          bounds.width > 0 ? availW / bounds.width : maxZoom,
          bounds.height > 0 ? availH / bounds.height : maxZoom
        );

  const zoom = Math.min(maxZoom, Math.max(minZoom, rawZoom));
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;

  return {
    scrollX: canvasSize.width / (2 * zoom) - centerX,
    scrollY: canvasSize.height / (2 * zoom) - centerY,
    zoom
  };
}
