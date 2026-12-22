import type { BaseElement, PointTuple } from '@ext/whiteboard/shared/format';
import type { DrawOp, PathCommand, RoughDrawable } from '@ext/whiteboard/renderer/core/drawOps';
import {
  boundsFromPoints,
  distanceBetween,
  distanceToSegment,
  pointFromTuple,
  pointToTuple,
  type Point
} from '@ext/whiteboard/renderer/core/geometry';
import type { CreateInput, ResizeChange } from '@ext/whiteboard/renderer/elements/types';
import {
  computeElbowPoints,
  cubicSegmentsToPathCommands,
  getLinearCubicSegments,
  getRenderedLinearPoints,
  pointAlongPolyline,
  resolveLinearPathType,
  simplifyOrthogonalPolyline,
  type LinearPathElement
} from './linearPath';
import { buildRoughOptions, getRoughGenerator } from './roughDraw';
import {
  cleanZero,
  computeBoxResize,
  createBaseFields,
  pathCommandsToSvgPath
} from './shapeHelpers';

const SNAP_INCREMENT_RADIANS = Math.PI / 12;
const TRIG_EPSILON = 1e-12;

export interface NormalizedPointsBox {
  x: number;
  y: number;
  width: number;
  height: number;
  points: PointTuple[];
}

/**
 * Given scene `origin` and relative `rawPoints`, normalize so the returned `points`
 * sit inside `[0..width, 0..height]` with minimum coordinates at `(0, 0)`.
 */
export function normalizePointsToOrigin(
  origin: Point,
  rawPoints: readonly PointTuple[]
): NormalizedPointsBox {
  if (rawPoints.length === 0) {
    return { x: cleanZero(origin.x), y: cleanZero(origin.y), width: 0, height: 0, points: [] };
  }
  const worldPoints = rawPoints.map(([px, py]) => ({ x: origin.x + px, y: origin.y + py }));
  return normalizeWorldPoints(worldPoints);
}

/** Compute bounding box of scene-space `worldPoints` and normalize them relative to `(box.x, box.y)`. */
export function normalizeWorldPoints(worldPoints: readonly Point[]): NormalizedPointsBox {
  const box = boundsFromPoints(worldPoints);
  return {
    x: cleanZero(box.x),
    y: cleanZero(box.y),
    width: cleanZero(box.width),
    height: cleanZero(box.height),
    points: worldPoints.map(pt => [cleanZero(pt.x - box.x), cleanZero(pt.y - box.y)])
  };
}

/** Snap the segment `anchor -> target` to the nearest 15-degree angle while preserving length. */
export function snapPointTo15Degrees(anchor: Point, target: Point): Point {
  const dx = target.x - anchor.x;
  const dy = target.y - anchor.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return { x: cleanZero(target.x), y: cleanZero(target.y) };

  const angle = Math.atan2(dy, dx);
  const snapped = Math.round(angle / SNAP_INCREMENT_RADIANS) * SNAP_INCREMENT_RADIANS;
  const cos = Math.abs(Math.cos(snapped)) < TRIG_EPSILON ? 0 : Math.cos(snapped);
  const sin = Math.abs(Math.sin(snapped)) < TRIG_EPSILON ? 0 : Math.sin(snapped);

  return {
    x: cleanZero(anchor.x + length * cos),
    y: cleanZero(anchor.y + length * sin)
  };
}

/**
 * Resize a `points`-based element via `change.kind === 'box'` (scaling, flipping and normalizing).
 */
export function resizePointsBox<E extends BaseElement & { points: PointTuple[] }>(
  el: E,
  change: Extract<ResizeChange, { kind: 'box' }>
): E {
  const { bounds, flippedX, flippedY } = computeBoxResize(
    { x: el.x, y: el.y, width: el.width, height: el.height },
    change
  );

  const scaleX = el.width > 0 ? bounds.width / el.width : 0;
  const scaleY = el.height > 0 ? bounds.height / el.height : 0;

  const scaledWorld = el.points.map(([px, py]): Point => {
    const localX = el.width > 0 ? (flippedX ? el.width - px : px) * scaleX : 0;
    const localY = el.height > 0 ? (flippedY ? el.height - py : py) * scaleY : 0;
    return { x: bounds.x + localX, y: bounds.y + localY };
  });

  if (scaledWorld.length === 0) {
    return { ...el, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  }

  const normalized = normalizeWorldPoints(scaledWorld);
  return {
    ...el,
    x: normalized.x,
    y: normalized.y,
    width: normalized.width,
    height: normalized.height,
    points: normalized.points
  };
}

/** Build normalized `BaseElement` + `points` fields for linear/freedraw `createDefault`. */
export function createPointsElementFields<TType extends string>(
  type: TType,
  input: CreateInput,
  defaultPoints: readonly PointTuple[]
): BaseElement & { type: TType; points: PointTuple[] } {
  const rawPoints: PointTuple[] =
    input.points && input.points.length >= defaultPoints.length
      ? input.points.map(([px, py]) => [px, py])
      : defaultPoints.map(([px, py]) => [px, py]);
  const normalized = normalizePointsToOrigin({ x: input.x, y: input.y }, rawPoints);
  return {
    ...createBaseFields(type, input, normalized.width, normalized.height),
    type,
    x: normalized.x,
    y: normalized.y,
    width: normalized.width,
    height: normalized.height,
    points: normalized.points
  };
}

/** Resize a `points`-based linear element via an endpoint move, with optional 15-degree angle snap. */
export function applyEndpointResize<
  E extends BaseElement & Partial<LinearPathElement> & { points: PointTuple[] }
>(el: E, change: Extract<ResizeChange, { kind: 'endpoint' }>): E {
  if (resolveLinearPathType(el) === 'elbow' && el.points.length >= 3) {
    const localRoute = computeElbowPoints(el);
    const route = localRoute.map(([px, py]) => ({ x: el.x + px, y: el.y + py }));
    if (route.length >= 3) {
      const movedIndex = change.handle === 'start' ? 0 : route.length - 1;
      const anchorIndex = change.handle === 'start' ? 1 : route.length - 2;
      const targetPoint = change.snapAngle
        ? snapPointTo15Degrees(route[anchorIndex], change.point)
        : change.point;

      const prevPt = route[movedIndex];
      const cornerPt = route[anchorIndex];
      const endPieceHorizontal = Math.abs(prevPt.y - cornerPt.y) <= Math.abs(prevPt.x - cornerPt.x);

      route[movedIndex] = targetPoint;
      route[anchorIndex] = endPieceHorizontal
        ? { x: cornerPt.x, y: targetPoint.y }
        : { x: targetPoint.x, y: cornerPt.y };

      const simplified = simplifyOrthogonalPolyline(route.map(pointToTuple)).map(pointFromTuple);
      const normalized = normalizeWorldPoints(simplified);
      return {
        ...el,
        x: normalized.x,
        y: normalized.y,
        width: normalized.width,
        height: normalized.height,
        points: normalized.points
      };
    }
  }

  const worldPoints = el.points.map(([px, py]) => ({ x: el.x + px, y: el.y + py }));
  const movedIndex = change.handle === 'start' ? 0 : worldPoints.length - 1;
  const anchorIndex = change.handle === 'start' ? 1 : worldPoints.length - 2;
  const targetPoint = change.snapAngle
    ? snapPointTo15Degrees(worldPoints[anchorIndex], change.point)
    : change.point;

  worldPoints[movedIndex] = targetPoint;
  const normalized = normalizeWorldPoints(worldPoints);
  return {
    ...el,
    x: normalized.x,
    y: normalized.y,
    width: normalized.width,
    height: normalized.height,
    points: normalized.points
  };
}

/** Hit-test a local-space polyline against `localPoint` within `tolerance`. */
export function hitTestPolyline(
  points: readonly PointTuple[],
  localPoint: Point,
  tolerance: number
): boolean {
  if (points.length === 0) return false;
  if (points.length === 1) {
    return distanceBetween(localPoint, pointFromTuple(points[0])) <= tolerance;
  }
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = pointFromTuple(points[i]);
    const b = pointFromTuple(points[i + 1]);
    if (distanceToSegment(localPoint, a, b) <= tolerance) {
      return true;
    }
  }
  return false;
}

/** Convert polyline points to clean `M`/`L` path commands. */
export function polylineToPathCommands(points: readonly PointTuple[]): PathCommand[] {
  if (points.length === 0) return [];
  const commands: PathCommand[] = [{ cmd: 'M', x: points[0][0], y: points[0][1] }];
  for (let i = 1; i < points.length; i += 1) {
    commands.push({ cmd: 'L', x: points[i][0], y: points[i][1] });
  }
  return commands;
}

export { pointAlongPolyline };

/** Extract the rendered endpoint of a rough shaft so arrowheads meet hand-drawn tips cleanly. */
export function resolveRoughShaftTip(
  drawable: RoughDrawable,
  position: 'start' | 'end',
  fallback: Point
): Point {
  const pathSet = drawable.sets.find(set => set.type === 'path');
  if (!pathSet || pathSet.ops.length === 0) return fallback;

  if (position === 'start') {
    const first = pathSet.ops[0];
    if (first.data.length >= 2) {
      return { x: first.data[0], y: first.data[1] };
    }
    return fallback;
  }

  for (let i = pathSet.ops.length - 1; i >= 0; i -= 1) {
    const data = pathSet.ops[i].data;
    if (data.length >= 2) {
      return { x: data[data.length - 2], y: data[data.length - 1] };
    }
  }
  return fallback;
}

export interface LinearShaftDrawResult {
  ops: DrawOp[];
  startTip: Point;
  endTip: Point;
}

/** Emit clean or rough shaft DrawOps for `line` and `arrow` from the canonical path geometry. */
export function drawLinearShaft(
  el: Pick<BaseElement, 'width' | 'height' | 'seed' | 'style'> & LinearPathElement
): LinearShaftDrawResult {
  const { style } = el;
  const rendered = getRenderedLinearPoints(el);
  const cubics = getLinearCubicSegments(el);
  const fallbackPoint: PointTuple = el.points[0] ?? [0, 0];
  const startFallback =
    rendered.length > 0 ? pointFromTuple(rendered[0]) : pointFromTuple(fallbackPoint);
  const endFallback =
    rendered.length > 0
      ? pointFromTuple(rendered[rendered.length - 1])
      : pointFromTuple(el.points[el.points.length - 1] ?? fallbackPoint);

  const drawablePolyline =
    rendered.length >= 2 ? rendered : [pointToTuple(startFallback), pointToTuple(endFallback)];
  const cleanCommands =
    cubics.length > 0
      ? cubicSegmentsToPathCommands(cubics)
      : polylineToPathCommands(drawablePolyline);

  if (style.roughness === 0) {
    return {
      ops: [
        {
          kind: 'path',
          commands: cleanCommands,
          stroke: style.stroke,
          strokeWidth: style.strokeWidth,
          strokeStyle: style.strokeStyle,
          lineCap: 'round',
          lineJoin: 'round'
        }
      ],
      startTip: startFallback,
      endTip: endFallback
    };
  }

  const generator = getRoughGenerator();
  const roughOptions = buildRoughOptions(el, {
    isLinear: true,
    continuousPath: cubics.length > 0,
    fillAllowed: false
  });
  const drawable =
    cubics.length > 0
      ? generator.path(pathCommandsToSvgPath(cleanCommands), roughOptions)
      : generator.linearPath(
          drawablePolyline.map(([x, y]) => [x, y]),
          roughOptions
        );

  return {
    ops: [
      {
        kind: 'rough',
        drawable,
        stroke: style.stroke,
        strokeWidth: style.strokeWidth,
        strokeStyle: style.strokeStyle
      }
    ],
    startTip: resolveRoughShaftTip(drawable, 'start', startFallback),
    endTip: resolveRoughShaftTip(drawable, 'end', endFallback)
  };
}
