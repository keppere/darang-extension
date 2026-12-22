import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { CanvasSize, ViewportState } from '@ext/whiteboard/renderer/core/editorContext';
import { boundsIntersect, unionBounds } from '@ext/whiteboard/renderer/core/geometry';
import { getElementBounds } from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import {
  DEFAULT_VIEWPORT,
  getVisibleSceneBounds,
  zoomToFitBounds
} from '@ext/whiteboard/renderer/core/viewport';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';

/** Return true when `viewport` equals `DEFAULT_VIEWPORT` (0, 0, zoom 1). */
export function isDefaultViewport(viewport: ViewportState): boolean {
  return (
    viewport.scrollX === DEFAULT_VIEWPORT.scrollX &&
    viewport.scrollY === DEFAULT_VIEWPORT.scrollY &&
    viewport.zoom === DEFAULT_VIEWPORT.zoom
  );
}

/** Compute the union scene bounds of `elements`, or `undefined` when empty. */
export function getSceneContentBounds(
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry
) {
  if (elements.length === 0) return undefined;
  return unionBounds(elements.map(el => getElementBounds(el, registry.get(el.type))));
}

/**
 * Return true when at least one element's scene bounds intersects the visible canvas area.
 * Returns true when `elements` is empty or `canvasSize` is not yet measured (`0x0`).
 */
export function hasVisibleSceneContent(
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry,
  viewport: ViewportState,
  canvasSize: CanvasSize
): boolean {
  if (elements.length === 0 || canvasSize.width <= 0 || canvasSize.height <= 0) {
    return true;
  }
  const visible = getVisibleSceneBounds(viewport, canvasSize, 0);
  for (const el of elements) {
    const bounds = getElementBounds(el, registry.get(el.type));
    if (boundsIntersect(bounds, visible)) {
      return true;
    }
  }
  return false;
}

/**
 * If `session` has content, a measurable `canvasSize`, and is currently at `DEFAULT_VIEWPORT`,
 * zoom-to-fit the content capped at 100%. Returns `true` when the viewport was updated.
 */
export function fitViewportToScene(session: WhiteboardSession, canvasSize: CanvasSize): boolean {
  if (canvasSize.width <= 0 || canvasSize.height <= 0) return false;
  if (!isDefaultViewport(session.getViewport())) return false;
  const bounds = getSceneContentBounds(session.getElements(), session.elements);
  if (!bounds) return false;
  session.setViewport(zoomToFitBounds(bounds, canvasSize, { maxZoom: 1 }));
  return true;
}
