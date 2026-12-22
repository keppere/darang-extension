import type {
  ElementBinding,
  LinearPathType,
  PointTuple,
  WhiteboardElement
} from '@ext/whiteboard/shared/format';
import {
  getLinearMiddleHandlesLocal,
  resolveLinearPathType
} from '@ext/whiteboard/renderer/elements/shared/linearPath';
import type {
  BoxHandle,
  ElementDefinition,
  EndpointHandle
} from '@ext/whiteboard/renderer/elements/types';
import {
  boundsCenter,
  distanceBetween,
  normalizeBounds,
  pointFromTuple,
  rotatePoint,
  toWorldPoint,
  unrotatePoint,
  type Bounds,
  type Point
} from './geometry';
import { isBaseElement, translateElement } from './sceneHelpers';

export const BOX_HANDLES: readonly BoxHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export const CORNER_BOX_HANDLES: readonly BoxHandle[] = ['nw', 'ne', 'se', 'sw'];

export const HANDLE_HIT_RADIUS_PX = 8;
export const BOX_HANDLE_SIZE_PX = 6;
export const ENDPOINT_HANDLE_RADIUS_PX = 4;
export const MIDDLE_HANDLE_RADIUS_PX = 3.5;
export const ROTATION_HANDLE_OFFSET_PX = 20;
export const ROTATION_HANDLE_RADIUS_PX = 4;
export const MIN_MID_HANDLE_EDGE_PX = 20;
export const MIN_LINEAR_MIDDLE_HANDLE_PX = 24;

const BASE_HANDLE_ANGLES: Record<BoxHandle, number> = {
  nw: -Math.PI * 0.75,
  n: -Math.PI * 0.5,
  ne: -Math.PI * 0.25,
  e: 0,
  se: Math.PI * 0.25,
  s: Math.PI * 0.5,
  sw: Math.PI * 0.75,
  w: Math.PI
};

function hasLinearPoints(
  el: WhiteboardElement
): el is WhiteboardElement & { points: PointTuple[] } {
  if (!('points' in el) || !Array.isArray(el.points) || el.points.length < 2) {
    return false;
  }
  const first = el.points[0];
  const last = el.points[el.points.length - 1];
  return (
    Array.isArray(first) &&
    first.length === 2 &&
    typeof first[0] === 'number' &&
    typeof first[1] === 'number' &&
    Array.isArray(last) &&
    last.length === 2 &&
    typeof last[0] === 'number' &&
    typeof last[1] === 'number'
  );
}

/** Compute scene-space handle positions for a box-handled element from its unrotated box + angle. */
export function getBoxHandlePoints(bounds: Bounds, angle = 0): Record<BoxHandle, Point> {
  const left = bounds.x;
  const cx = bounds.x + bounds.width / 2;
  const right = bounds.x + bounds.width;
  const top = bounds.y;
  const cy = bounds.y + bounds.height / 2;
  const bottom = bounds.y + bounds.height;
  const center = { x: cx, y: cy };

  const raw: Record<BoxHandle, Point> = {
    nw: { x: left, y: top },
    n: { x: cx, y: top },
    ne: { x: right, y: top },
    e: { x: right, y: cy },
    se: { x: right, y: bottom },
    s: { x: cx, y: bottom },
    sw: { x: left, y: bottom },
    w: { x: left, y: cy }
  };

  if (angle === 0) return raw;
  return {
    nw: rotatePoint(raw.nw, center, angle),
    n: rotatePoint(raw.n, center, angle),
    ne: rotatePoint(raw.ne, center, angle),
    e: rotatePoint(raw.e, center, angle),
    se: rotatePoint(raw.se, center, angle),
    s: rotatePoint(raw.s, center, angle),
    sw: rotatePoint(raw.sw, center, angle),
    w: rotatePoint(raw.w, center, angle)
  };
}

/** Return the CSS resize cursor matching a box handle and optional element rotation. */
export function getBoxHandleCursor(handle: BoxHandle, angle = 0): string {
  const deg = (((BASE_HANDLE_ANGLES[handle] + angle) * 180) / Math.PI + 360) % 180;
  if (deg < 22.5 || deg >= 157.5) return 'ew-resize';
  if (deg < 67.5) return 'nwse-resize';
  if (deg < 112.5) return 'ns-resize';
  return 'nesw-resize';
}

/** Return the visible box handles for `bounds` at `zoom`, hiding middle-of-side handles when cramped. */
export function getVisibleBoxHandles(bounds: Bounds, zoom: number): BoxHandle[] {
  const handles: BoxHandle[] = [...CORNER_BOX_HANDLES];
  if (bounds.width * zoom >= MIN_MID_HANDLE_EDGE_PX) {
    handles.push('n', 's');
  }
  if (bounds.height * zoom >= MIN_MID_HANDLE_EDGE_PX) {
    handles.push('e', 'w');
  }
  return handles;
}

/** Hit-test the visible box handles in scene space (corners first) using a screen-pixel radius. */
export function hitTestBoxHandle(
  bounds: Bounds,
  scenePoint: Point,
  zoom: number,
  angle = 0,
  hitRadiusPx = HANDLE_HIT_RADIUS_PX
): BoxHandle | undefined {
  const tolerance = hitRadiusPx / zoom;
  const points = getBoxHandlePoints(bounds, angle);
  for (const handle of getVisibleBoxHandles(bounds, zoom)) {
    if (distanceBetween(scenePoint, points[handle]) <= tolerance) {
      return handle;
    }
  }
  return undefined;
}

/** Compute scene-space stem start and rotation handle centre for a selection frame. */
export function getRotationHandleGeometry(
  bounds: Bounds,
  zoom: number,
  angle = 0
): { stemStart: Point; handleCenter: Point } {
  const center = boundsCenter(bounds);
  const topMid: Point = { x: center.x, y: bounds.y };
  const stemStart = angle === 0 ? topMid : rotatePoint(topMid, center, angle);
  const safeZoom = zoom > 0 ? zoom : 1;
  const offsetScene = ROTATION_HANDLE_OFFSET_PX / safeZoom;
  return {
    stemStart,
    handleCenter: {
      x: stemStart.x + Math.sin(angle) * offsetScene,
      y: stemStart.y - Math.cos(angle) * offsetScene
    }
  };
}

/** Hit-test the rotation handle 20 px above the top centre of a selection frame. */
export function hitTestRotationHandle(
  bounds: Bounds,
  scenePoint: Point,
  zoom: number,
  angle = 0,
  hitRadiusPx = HANDLE_HIT_RADIUS_PX
): boolean {
  const { handleCenter } = getRotationHandleGeometry(bounds, zoom, angle);
  return distanceBetween(scenePoint, handleCenter) <= hitRadiusPx / zoom;
}

/** Extract scene-space start and end points for an endpoint-handled element (`line`, `arrow`, etc.). */
export function getElementEndpoints(
  el: WhiteboardElement,
  def: ElementDefinition
): { start: Point; end: Point } | undefined {
  if (!isBaseElement(el) || def.capabilities.handles !== 'endpoints') return undefined;
  if (!hasLinearPoints(el)) return undefined;
  const unrotatedBox: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
  const angle = el.angle ?? 0;
  const first = pointFromTuple(el.points[0]);
  const last = pointFromTuple(el.points[el.points.length - 1]);
  return {
    start: toWorldPoint(first, unrotatedBox, angle),
    end: toWorldPoint(last, unrotatedBox, angle)
  };
}

/** Hit-test endpoint handles (`start` / `end`) in scene space. */
export function hitTestEndpointHandle(
  el: WhiteboardElement,
  def: ElementDefinition,
  scenePoint: Point,
  zoom: number,
  hitRadiusPx = HANDLE_HIT_RADIUS_PX
): EndpointHandle | undefined {
  const endpoints = getElementEndpoints(el, def);
  if (!endpoints) return undefined;
  const tolerance = hitRadiusPx / zoom;
  if (distanceBetween(scenePoint, endpoints.end) <= tolerance) return 'end';
  if (distanceBetween(scenePoint, endpoints.start) <= tolerance) return 'start';
  return undefined;
}

export interface LinearPointHandle {
  pointIndex: number;
  point: Point;
}

export interface LinearMiddleHandle {
  segmentIndex: number;
  point: Point;
}

/**
 * Return scene-space handles for every interior control point of a `sharp` or `curved`
 * linear element. `elbow` elements return `[]` because corners have no point handles.
 */
export function getElementInteriorHandles(
  el: WhiteboardElement,
  def: ElementDefinition
): LinearPointHandle[] {
  if (!isBaseElement(el) || def.capabilities.handles !== 'endpoints') return [];
  if (!hasLinearPoints(el) || el.points.length < 3) return [];

  const linearEl = el as WhiteboardElement & { pathType?: LinearPathType };
  if (resolveLinearPathType(linearEl) === 'elbow') return [];

  const unrotatedBox: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
  const angle = el.angle ?? 0;
  const handles: LinearPointHandle[] = [];
  for (let i = 1; i < el.points.length - 1; i += 1) {
    handles.push({
      pointIndex: i,
      point: toWorldPoint(pointFromTuple(el.points[i]), unrotatedBox, angle)
    });
  }
  return handles;
}

/** Hit-test interior point handles in scene space, returning the hit `pointIndex`. */
export function hitTestInteriorHandle(
  el: WhiteboardElement,
  def: ElementDefinition,
  scenePoint: Point,
  zoom: number,
  hitRadiusPx = HANDLE_HIT_RADIUS_PX
): number | undefined {
  const handles = getElementInteriorHandles(el, def);
  if (handles.length === 0) return undefined;
  const tolerance = hitRadiusPx / zoom;
  for (let i = handles.length - 1; i >= 0; i -= 1) {
    if (distanceBetween(scenePoint, handles[i].point) <= tolerance) {
      return handles[i].pointIndex;
    }
  }
  return undefined;
}

/**
 * Compute scene-space middle handles for every segment of a linear element, hiding any handle
 * whose segment is shorter than `MIN_LINEAR_MIDDLE_HANDLE_PX` screen pixels at `zoom`.
 */
export function getElementMiddleHandles(
  el: WhiteboardElement,
  def: ElementDefinition,
  zoom = 1
): LinearMiddleHandle[] {
  if (!isBaseElement(el) || def.capabilities.handles !== 'endpoints') return [];
  if (!hasLinearPoints(el)) return [];

  const linearEl = el as WhiteboardElement & {
    points: PointTuple[];
    pathType?: LinearPathType;
    startBinding?: ElementBinding;
    endBinding?: ElementBinding;
  };
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const unrotatedBox: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
  const angle = el.angle ?? 0;

  return getLinearMiddleHandlesLocal(linearEl)
    .filter(seg => seg.segmentLength * safeZoom >= MIN_LINEAR_MIDDLE_HANDLE_PX)
    .map(seg => ({
      segmentIndex: seg.segmentIndex,
      point: toWorldPoint(seg.point, unrotatedBox, angle)
    }));
}

/** Hit-test visible segment middle handles in scene space, returning the hit `segmentIndex`. */
export function hitTestMiddleHandle(
  el: WhiteboardElement,
  def: ElementDefinition,
  scenePoint: Point,
  zoom: number,
  hitRadiusPx = HANDLE_HIT_RADIUS_PX
): number | undefined {
  const handles = getElementMiddleHandles(el, def, zoom);
  if (handles.length === 0) return undefined;
  const tolerance = hitRadiusPx / zoom;
  for (const handle of handles) {
    if (distanceBetween(scenePoint, handle.point) <= tolerance) {
      return handle.segmentIndex;
    }
  }
  return undefined;
}

export interface ResizeBoxOptions {
  preserveAspect?: boolean;
  fromCenter?: boolean;
  angle?: number;
  minSize?: number;
}

/**
 * Compute raw signed handle-moved bounds in unrotated element space without normalizing flips
 * or applying aspect/centering twice, so `ElementDefinition.resize` performs them canonically once.
 */
export function computeHandleResizeBounds(
  startBounds: Bounds,
  handle: BoxHandle,
  worldDelta: Point,
  options: { angle?: number; minSize?: number; fromCenter?: boolean } = {}
): Bounds {
  const angle = options.angle ?? 0;
  const delta = angle === 0 ? worldDelta : unrotatePoint(worldDelta, { x: 0, y: 0 }, angle);
  const minSize = options.minSize ?? 0;
  const fromCenter = options.fromCenter ?? false;

  const movesLeft = handle === 'nw' || handle === 'w' || handle === 'sw';
  const movesRight = handle === 'ne' || handle === 'e' || handle === 'se';
  const movesTop = handle === 'nw' || handle === 'n' || handle === 'ne';
  const movesBottom = handle === 'sw' || handle === 's' || handle === 'se';

  let left = startBounds.x;
  let right = startBounds.x + startBounds.width;
  let top = startBounds.y;
  let bottom = startBounds.y + startBounds.height;

  if (movesLeft) left += delta.x;
  if (movesRight) right += delta.x;
  if (movesTop) top += delta.y;
  if (movesBottom) bottom += delta.y;

  if (minSize > 0) {
    if (fromCenter) {
      const cx = startBounds.x + startBounds.width / 2;
      const cy = startBounds.y + startBounds.height / 2;
      const halfMin = minSize / 2;
      if (movesLeft && Math.abs(cx - left) < halfMin) left = cx - halfMin;
      if (movesRight && Math.abs(right - cx) < halfMin) right = cx + halfMin;
      if (movesTop && Math.abs(cy - top) < halfMin) top = cy - halfMin;
      if (movesBottom && Math.abs(bottom - cy) < halfMin) bottom = cy + halfMin;
    } else {
      if (movesLeft && Math.abs(right - left) < minSize) left = right - minSize;
      if (movesRight && Math.abs(right - left) < minSize) right = left + minSize;
      if (movesTop && Math.abs(bottom - top) < minSize) top = bottom - minSize;
      if (movesBottom && Math.abs(bottom - top) < minSize) bottom = top + minSize;
    }
  }

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  };
}

/**
 * Compute the resized unrotated bounding box given a starting box, dragged handle,
 * scene-space pointer delta, and Shift (`preserveAspect`) / Alt (`fromCenter`) modifiers.
 */
export function computeResizedBox(
  startBounds: Bounds,
  handle: BoxHandle,
  worldDelta: Point,
  options: ResizeBoxOptions = {}
): Bounds {
  const angle = options.angle ?? 0;
  const delta = angle === 0 ? worldDelta : unrotatePoint(worldDelta, { x: 0, y: 0 }, angle);
  const minSize = options.minSize ?? 0;

  const movesLeft = handle === 'nw' || handle === 'w' || handle === 'sw';
  const movesRight = handle === 'ne' || handle === 'e' || handle === 'se';
  const movesTop = handle === 'nw' || handle === 'n' || handle === 'ne';
  const movesBottom = handle === 'sw' || handle === 's' || handle === 'se';
  const aspect =
    startBounds.width > 0 && startBounds.height > 0 ? startBounds.width / startBounds.height : 1;

  if (options.fromCenter) {
    const center = boundsCenter(startBounds);
    let halfW = startBounds.width / 2;
    let halfH = startBounds.height / 2;

    if (movesLeft) halfW -= delta.x;
    else if (movesRight) halfW += delta.x;
    if (movesTop) halfH -= delta.y;
    else if (movesBottom) halfH += delta.y;

    if (options.preserveAspect) {
      const signW = halfW < 0 ? -1 : 1;
      const signH = halfH < 0 ? -1 : 1;
      if ((movesLeft || movesRight) && (movesTop || movesBottom)) {
        if (Math.abs(halfW) / aspect >= Math.abs(halfH)) {
          halfH = (Math.abs(halfW) / aspect) * signH;
        } else {
          halfW = Math.abs(halfH) * aspect * signW;
        }
      } else if (movesLeft || movesRight) {
        halfH = (Math.abs(halfW) / aspect) * signH;
      } else {
        halfW = Math.abs(halfH) * aspect * signW;
      }
    }

    const width = Math.max(minSize, Math.abs(halfW) * 2);
    const height = Math.max(minSize, Math.abs(halfH) * 2);
    return {
      x: center.x - width / 2,
      y: center.y - height / 2,
      width,
      height
    };
  }

  let left = startBounds.x;
  let right = startBounds.x + startBounds.width;
  let top = startBounds.y;
  let bottom = startBounds.y + startBounds.height;

  if (movesLeft) left += delta.x;
  if (movesRight) right += delta.x;
  if (movesTop) top += delta.y;
  if (movesBottom) bottom += delta.y;

  if (options.preserveAspect) {
    const w = right - left;
    const h = bottom - top;
    const signW = w < 0 ? -1 : 1;
    const signH = h < 0 ? -1 : 1;

    if ((movesLeft || movesRight) && (movesTop || movesBottom)) {
      if (Math.abs(w) / aspect >= Math.abs(h)) {
        const targetH = (Math.abs(w) / aspect) * signH;
        if (movesTop) top = bottom - targetH;
        else bottom = top + targetH;
      } else {
        const targetW = Math.abs(h) * aspect * signW;
        if (movesLeft) left = right - targetW;
        else right = left + targetW;
      }
    } else if (movesLeft || movesRight) {
      const targetH = Math.abs(w) / aspect;
      const cy = startBounds.y + startBounds.height / 2;
      top = cy - targetH / 2;
      bottom = cy + targetH / 2;
    } else {
      const targetW = Math.abs(h) * aspect;
      const cx = startBounds.x + startBounds.width / 2;
      left = cx - targetW / 2;
      right = cx + targetW / 2;
    }
  }

  const normalized = normalizeBounds(left, top, right, bottom);
  if (minSize <= 0) return normalized;

  const width = Math.max(minSize, normalized.width);
  const height = Math.max(minSize, normalized.height);
  const flippedX = right < left;
  const flippedY = bottom < top;
  const anchorRightX = movesLeft && !flippedX;
  const anchorBottomY = movesTop && !flippedY;

  return {
    x: anchorRightX ? normalized.x + normalized.width - width : normalized.x,
    y: anchorBottomY ? normalized.y + normalized.height - height : normalized.y,
    width,
    height
  };
}

function getFixedHandleAnchorUv(handle: BoxHandle, fromCenter: boolean): { u: number; v: number } {
  if (fromCenter) return { u: 0.5, v: 0.5 };
  const u =
    handle === 'nw' || handle === 'w' || handle === 'sw'
      ? 1
      : handle === 'ne' || handle === 'e' || handle === 'se'
        ? 0
        : 0.5;
  const v =
    handle === 'nw' || handle === 'n' || handle === 'ne'
      ? 1
      : handle === 'sw' || handle === 's' || handle === 'se'
        ? 0
        : 0.5;
  return { u, v };
}

/**
 * Pin the opposite handle (or centre when `fromCenter` is true) of a resized element back to its
 * pre-resize world-space coordinate after `ElementDefinition.resize()` finishes.
 */
export function pinResizedElementToFixedPoint<E extends WhiteboardElement>(
  startBounds: Bounds,
  handle: BoxHandle,
  rawBounds: Bounds,
  resized: E,
  fromCenter: boolean
): E {
  const angle = resized.angle ?? 0;
  if (angle === 0) return resized;

  const { u, v } = getFixedHandleAnchorUv(handle, fromCenter);
  const flippedX = !fromCenter && rawBounds.width < 0;
  const flippedY = !fromCenter && rawBounds.height < 0;
  const afterU = flippedX ? 1 - u : u;
  const afterV = flippedY ? 1 - v : v;

  const beforeAnchor = toWorldPoint(
    { x: u * startBounds.width, y: v * startBounds.height },
    startBounds,
    angle
  );
  const afterBox: Bounds = {
    x: resized.x,
    y: resized.y,
    width: resized.width,
    height: resized.height
  };
  const afterAnchor = toWorldPoint(
    { x: afterU * afterBox.width, y: afterV * afterBox.height },
    afterBox,
    angle
  );
  const dx = beforeAnchor.x - afterAnchor.x;
  const dy = beforeAnchor.y - afterAnchor.y;
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) return resized;
  return translateElement(resized, dx, dy, false) as E;
}
