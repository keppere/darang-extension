import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { BoxHandle } from '@ext/whiteboard/renderer/elements/types';
import type { SnapGuide } from './editorContext';
import { boundsIntersect, rotatedBounds, type Bounds } from './geometry';
import { isBaseElement } from './textLayout';

export const DEFAULT_SNAP_TOLERANCE_PX = 8;
const SNAP_EQUALITY_EPSILON = 1e-6;

export interface SnapTarget {
  id: string;
  bounds: Bounds;
  xPoints: readonly [number, number, number];
  yPoints: readonly [number, number, number];
}

export interface SnapIndexOptions {
  excludeIds?: ReadonlySet<string> | readonly string[];
  viewportBounds?: Bounds;
  getBounds?: (element: WhiteboardElement) => Bounds;
}

export interface SnapMoveOptions extends SnapIndexOptions {
  zoom: number;
  tolerancePx?: number;
  disabled?: boolean;
  targets?: readonly SnapTarget[];
}

export interface SnapResizeOptions extends SnapMoveOptions {
  handle: BoxHandle;
  preserveAspect?: boolean;
  fromCenter?: boolean;
  minSize?: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  bounds: Bounds;
  guides: SnapGuide[];
}

interface AxisMatch {
  offset: number;
  snappedValues: number[];
}

function isExcluded(id: string, excludeIds?: ReadonlySet<string> | readonly string[]): boolean {
  if (!excludeIds) return false;
  if (excludeIds instanceof Set) return excludeIds.has(id);
  return (excludeIds as readonly string[]).includes(id);
}

function resolveElementBounds(
  element: WhiteboardElement,
  registry?: ElementRegistry,
  getBounds?: (element: WhiteboardElement) => Bounds
): Bounds {
  if (getBounds) {
    return getBounds(element);
  }
  const def = registry?.get(element.type);
  if (def && isBaseElement(element)) {
    return def.bounds(element);
  }
  const raw: Bounds = {
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height
  };
  const angle = element.angle ?? 0;
  return angle === 0 ? raw : rotatedBounds(raw, angle);
}

/** Build reusable snap target entries, optionally filtered to elements intersecting `viewportBounds`. */
export function buildSnapTargets(
  elements: readonly WhiteboardElement[],
  registry?: ElementRegistry,
  options: SnapIndexOptions = {}
): SnapTarget[] {
  const targets: SnapTarget[] = [];
  const { excludeIds, viewportBounds, getBounds } = options;

  for (const el of elements) {
    if (isExcluded(el.id, excludeIds)) continue;
    const bounds = resolveElementBounds(el, registry, getBounds);
    if (viewportBounds && !boundsIntersect(bounds, viewportBounds)) continue;

    targets.push({
      id: el.id,
      bounds,
      xPoints: [bounds.x, bounds.x + bounds.width / 2, bounds.x + bounds.width],
      yPoints: [bounds.y, bounds.y + bounds.height / 2, bounds.y + bounds.height]
    });
  }

  return targets;
}

function computeSceneTolerance(zoom: number, tolerancePx: number, disabled?: boolean): number {
  if (disabled) return 0;
  if (!Number.isFinite(zoom) || zoom <= 0) return 0;
  if (!Number.isFinite(tolerancePx) || tolerancePx <= 0) return 0;
  return tolerancePx / zoom;
}

function findBestAxisSnap(
  movingValues: readonly number[],
  targets: readonly SnapTarget[],
  axis: 'x' | 'y',
  tolerance: number
): AxisMatch | undefined {
  let bestAbsDelta = Infinity;
  let bestOffset = 0;
  let found = false;

  for (const target of targets) {
    const targetValues = axis === 'x' ? target.xPoints : target.yPoints;
    for (const mVal of movingValues) {
      for (const tVal of targetValues) {
        const delta = tVal - mVal;
        const absDelta = Math.abs(delta);
        if (absDelta > tolerance + SNAP_EQUALITY_EPSILON) continue;
        if (!found || absDelta < bestAbsDelta - SNAP_EQUALITY_EPSILON) {
          bestAbsDelta = absDelta;
          bestOffset = delta;
          found = true;
        }
      }
    }
  }

  if (!found) return undefined;
  return {
    offset: bestOffset === 0 ? 0 : bestOffset,
    snappedValues: movingValues.map(v => v + bestOffset)
  };
}

function collectAxisGuides(
  snappedBounds: Bounds,
  snappedAnchorValues: readonly number[],
  targets: readonly SnapTarget[],
  axis: 'x' | 'y'
): SnapGuide[] {
  const guidesByPosition = new Map<number, { minSpan: number; maxSpan: number }>();

  const movingSpanMin = axis === 'x' ? snappedBounds.y : snappedBounds.x;
  const movingSpanMax =
    axis === 'x' ? snappedBounds.y + snappedBounds.height : snappedBounds.x + snappedBounds.width;

  for (const anchorVal of snappedAnchorValues) {
    for (const target of targets) {
      const targetValues = axis === 'x' ? target.xPoints : target.yPoints;
      for (const tVal of targetValues) {
        if (Math.abs(tVal - anchorVal) <= SNAP_EQUALITY_EPSILON) {
          const tSpanMin = axis === 'x' ? target.bounds.y : target.bounds.x;
          const tSpanMax =
            axis === 'x'
              ? target.bounds.y + target.bounds.height
              : target.bounds.x + target.bounds.width;

          const existing = guidesByPosition.get(tVal);
          const spanMin = Math.min(movingSpanMin, tSpanMin);
          const spanMax = Math.max(movingSpanMax, tSpanMax);
          if (existing) {
            existing.minSpan = Math.min(existing.minSpan, spanMin);
            existing.maxSpan = Math.max(existing.maxSpan, spanMax);
          } else {
            guidesByPosition.set(tVal, { minSpan: spanMin, maxSpan: spanMax });
          }
        }
      }
    }
  }

  const guides: SnapGuide[] = [];
  for (const [position, span] of guidesByPosition) {
    guides.push({
      axis,
      position,
      start: span.minSpan,
      end: span.maxSpan
    });
  }
  return guides;
}

function resolveTargets(
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry | undefined,
  options: SnapMoveOptions
): readonly SnapTarget[] {
  if (options.targets) {
    if (!options.excludeIds && !options.viewportBounds) return options.targets;
    return options.targets.filter(target => {
      if (isExcluded(target.id, options.excludeIds)) return false;
      if (options.viewportBounds && !boundsIntersect(target.bounds, options.viewportBounds)) {
        return false;
      }
      return true;
    });
  }
  return buildSnapTargets(elements, registry, options);
}

/**
 * Snap a moving bounding box's left/center/right and top/middle/bottom to other visible elements.
 * Returns the scene-space delta `{ dx, dy }`, snapped bounds and guide lines.
 */
export function snapMove(
  movingBounds: Bounds,
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry | undefined,
  options: SnapMoveOptions
): SnapResult {
  const tolerance = computeSceneTolerance(
    options.zoom,
    options.tolerancePx ?? DEFAULT_SNAP_TOLERANCE_PX,
    options.disabled
  );
  if (tolerance <= 0) {
    return { dx: 0, dy: 0, bounds: movingBounds, guides: [] };
  }

  const targets = resolveTargets(elements, registry, options);
  if (targets.length === 0) {
    return { dx: 0, dy: 0, bounds: movingBounds, guides: [] };
  }

  const xValues = [
    movingBounds.x,
    movingBounds.x + movingBounds.width / 2,
    movingBounds.x + movingBounds.width
  ];
  const yValues = [
    movingBounds.y,
    movingBounds.y + movingBounds.height / 2,
    movingBounds.y + movingBounds.height
  ];

  const xMatch = findBestAxisSnap(xValues, targets, 'x', tolerance);
  const yMatch = findBestAxisSnap(yValues, targets, 'y', tolerance);

  const dx = xMatch?.offset ?? 0;
  const dy = yMatch?.offset ?? 0;
  if (dx === 0 && dy === 0 && !xMatch && !yMatch) {
    return { dx: 0, dy: 0, bounds: movingBounds, guides: [] };
  }

  const snappedBounds: Bounds = {
    x: movingBounds.x + dx,
    y: movingBounds.y + dy,
    width: movingBounds.width,
    height: movingBounds.height
  };

  const guides: SnapGuide[] = [];
  if (xMatch) {
    guides.push(...collectAxisGuides(snappedBounds, xMatch.snappedValues, targets, 'x'));
  }
  if (yMatch) {
    guides.push(...collectAxisGuides(snappedBounds, yMatch.snappedValues, targets, 'y'));
  }

  return { dx, dy, bounds: snappedBounds, guides };
}

function getHandleAxes(handle: BoxHandle): {
  horizontal: 'left' | 'right' | 'none';
  vertical: 'top' | 'bottom' | 'none';
} {
  const horizontal = handle.includes('w') ? 'left' : handle.includes('e') ? 'right' : 'none';
  const vertical = handle.includes('n') ? 'top' : handle.includes('s') ? 'bottom' : 'none';
  return { horizontal, vertical };
}

function applyEdgeSnapToBounds(
  bounds: Bounds,
  horizontal: 'left' | 'right' | 'none',
  vertical: 'top' | 'bottom' | 'none',
  dx: number,
  dy: number,
  fromCenter: boolean,
  minSize: number
): Bounds | undefined {
  let { x, y, width, height } = bounds;

  if (horizontal === 'left') {
    if (fromCenter) {
      x += dx;
      width -= 2 * dx;
    } else {
      x += dx;
      width -= dx;
    }
  } else if (horizontal === 'right') {
    if (fromCenter) {
      x -= dx;
      width += 2 * dx;
    } else {
      width += dx;
    }
  }

  if (vertical === 'top') {
    if (fromCenter) {
      y += dy;
      height -= 2 * dy;
    } else {
      y += dy;
      height -= dy;
    }
  } else if (vertical === 'bottom') {
    if (fromCenter) {
      y -= dy;
      height += 2 * dy;
    } else {
      height += dy;
    }
  }

  if (width < minSize || height < minSize) return undefined;
  return { x, y, width, height };
}

function applyAspectSnap(
  draftBounds: Bounds,
  horizontal: 'left' | 'right',
  vertical: 'top' | 'bottom',
  delta: number,
  drivenBy: 'x' | 'y',
  fromCenter: boolean,
  minSize: number
): Bounds | undefined {
  const aspect =
    draftBounds.height > 0 && draftBounds.width > 0 ? draftBounds.width / draftBounds.height : 1;

  let dx = 0;
  let dy = 0;

  if (drivenBy === 'x') {
    const newWidth =
      horizontal === 'left'
        ? fromCenter
          ? draftBounds.width - 2 * delta
          : draftBounds.width - delta
        : fromCenter
          ? draftBounds.width + 2 * delta
          : draftBounds.width + delta;
    if (newWidth < minSize) return undefined;
    const newHeight = newWidth / aspect;
    if (newHeight < minSize) return undefined;
    const dh = newHeight - draftBounds.height;
    dx = delta;
    dy = vertical === 'top' ? (fromCenter ? -dh / 2 : -dh) : fromCenter ? dh / 2 : dh;
  } else {
    const newHeight =
      vertical === 'top'
        ? fromCenter
          ? draftBounds.height - 2 * delta
          : draftBounds.height - delta
        : fromCenter
          ? draftBounds.height + 2 * delta
          : draftBounds.height + delta;
    if (newHeight < minSize) return undefined;
    const newWidth = newHeight * aspect;
    if (newWidth < minSize) return undefined;
    const dw = newWidth - draftBounds.width;
    dy = delta;
    dx = horizontal === 'left' ? (fromCenter ? -dw / 2 : -dw) : fromCenter ? dw / 2 : dw;
  }

  return applyEdgeSnapToBounds(draftBounds, horizontal, vertical, dx, dy, fromCenter, minSize);
}

/**
 * Snap the moving edge(s) of a resize operation to visible element edges and centres.
 * Only active edge(s) for `options.handle` move; fixed edges remain anchored.
 */
export function snapResize(
  draftBounds: Bounds,
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry | undefined,
  options: SnapResizeOptions
): SnapResult {
  const tolerance = computeSceneTolerance(
    options.zoom,
    options.tolerancePx ?? DEFAULT_SNAP_TOLERANCE_PX,
    options.disabled
  );
  if (tolerance <= 0) {
    return { dx: 0, dy: 0, bounds: draftBounds, guides: [] };
  }

  const targets = resolveTargets(elements, registry, options);
  if (targets.length === 0) {
    return { dx: 0, dy: 0, bounds: draftBounds, guides: [] };
  }

  const { horizontal, vertical } = getHandleAxes(options.handle);
  const fromCenter = options.fromCenter ?? false;
  const minSize = options.minSize ?? 0;

  const activeX =
    horizontal === 'left'
      ? [draftBounds.x]
      : horizontal === 'right'
        ? [draftBounds.x + draftBounds.width]
        : [];
  const activeY =
    vertical === 'top'
      ? [draftBounds.y]
      : vertical === 'bottom'
        ? [draftBounds.y + draftBounds.height]
        : [];

  const xMatch =
    activeX.length > 0 ? findBestAxisSnap(activeX, targets, 'x', tolerance) : undefined;
  const yMatch =
    activeY.length > 0 ? findBestAxisSnap(activeY, targets, 'y', tolerance) : undefined;

  if (options.preserveAspect && horizontal !== 'none' && vertical !== 'none') {
    const chooseX = xMatch && (!yMatch || Math.abs(xMatch.offset) <= Math.abs(yMatch.offset));
    const chosenMatch = chooseX ? xMatch : yMatch;
    if (!chosenMatch) {
      return { dx: 0, dy: 0, bounds: draftBounds, guides: [] };
    }
    const nextBounds = applyAspectSnap(
      draftBounds,
      horizontal,
      vertical,
      chosenMatch.offset,
      chooseX ? 'x' : 'y',
      fromCenter,
      minSize
    );
    if (!nextBounds) {
      return { dx: 0, dy: 0, bounds: draftBounds, guides: [] };
    }
    const edgeX = horizontal === 'left' ? nextBounds.x : nextBounds.x + nextBounds.width;
    const edgeY = vertical === 'top' ? nextBounds.y : nextBounds.y + nextBounds.height;
    const guides = [
      ...collectAxisGuides(nextBounds, [edgeX], targets, 'x'),
      ...collectAxisGuides(nextBounds, [edgeY], targets, 'y')
    ];
    return {
      dx: edgeX - activeX[0],
      dy: edgeY - activeY[0],
      bounds: nextBounds,
      guides
    };
  }

  let dx = xMatch?.offset ?? 0;
  let dy = yMatch?.offset ?? 0;
  let nextBounds = applyEdgeSnapToBounds(
    draftBounds,
    horizontal,
    vertical,
    dx,
    dy,
    fromCenter,
    minSize
  );

  if (!nextBounds) {
    // Retry independent axes if one axis would collapse below minSize.
    const tryX = applyEdgeSnapToBounds(
      draftBounds,
      horizontal,
      vertical,
      dx,
      0,
      fromCenter,
      minSize
    );
    const tryY = applyEdgeSnapToBounds(
      draftBounds,
      horizontal,
      vertical,
      0,
      dy,
      fromCenter,
      minSize
    );
    if (tryX) {
      dy = 0;
      nextBounds = tryX;
    } else if (tryY) {
      dx = 0;
      nextBounds = tryY;
    } else {
      return { dx: 0, dy: 0, bounds: draftBounds, guides: [] };
    }
  }

  const guides: SnapGuide[] = [];
  if (xMatch && (dx !== 0 || Math.abs(xMatch.offset) <= SNAP_EQUALITY_EPSILON)) {
    const snappedX = horizontal === 'left' ? nextBounds.x : nextBounds.x + nextBounds.width;
    guides.push(...collectAxisGuides(nextBounds, [snappedX], targets, 'x'));
  }
  if (yMatch && (dy !== 0 || Math.abs(yMatch.offset) <= SNAP_EQUALITY_EPSILON)) {
    const snappedY = vertical === 'top' ? nextBounds.y : nextBounds.y + nextBounds.height;
    guides.push(...collectAxisGuides(nextBounds, [snappedY], targets, 'y'));
  }

  return { dx, dy, bounds: nextBounds, guides };
}
