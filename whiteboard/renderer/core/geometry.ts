import type { PointTuple } from '@ext/whiteboard/shared/format';

/** 2D point in scene or local element space. */
export interface Point {
  x: number;
  y: number;
}

/** Axis-aligned rectangle in scene or local element space. */
export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Shape boundary in local element space (0..width, 0..height), used for orbit bindings. */
export type Outline =
  | { kind: 'polygon'; points: Point[] }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'roundedRect'; x: number; y: number; width: number; height: number; radius: number };

export function point(x: number, y: number): Point {
  return { x, y };
}

export function pointFromTuple(tuple: readonly [number, number]): Point {
  return { x: tuple[0], y: tuple[1] };
}

export function pointToTuple(p: Point): PointTuple {
  return [p.x, p.y];
}

export function addPoints(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function subtractPoints(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scalePoint(p: Point, factor: number): Point {
  return { x: p.x * factor, y: p.y * factor };
}

export function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function lerpPoint(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function distanceSquared(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function distanceBetween(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Shortest Euclidean distance from `p` to line segment `a`–`b`. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return distanceBetween(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return distanceBetween(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** Round a coordinate for committed scene values (2 decimal places by default). */
export function roundCoord(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

export function roundPoint(p: Point, decimals = 2): Point {
  return { x: roundCoord(p.x, decimals), y: roundCoord(p.y, decimals) };
}

/** Rotate `p` around `center` by `angle` radians (positive clockwise in screen/canvas space). */
export function rotatePoint(p: Point, center: Point, angle: number): Point {
  if (angle === 0) return { x: p.x, y: p.y };
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos
  };
}

/** Inverse rotation of `rotatePoint` (`-angle` around `center`). */
export function unrotatePoint(p: Point, center: Point, angle: number): Point {
  return angle === 0 ? { x: p.x, y: p.y } : rotatePoint(p, center, -angle);
}

export function boundsCenter(bounds: Bounds): Point {
  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2
  };
}

/**
 * Convert a scene-space point into the element's unrotated local space (origin at `(bounds.x, bounds.y)`),
 * undoing rotation around `boundsCenter(bounds)`.
 */
export function toLocalPoint(worldPoint: Point, bounds: Bounds, angle = 0): Point {
  const unrotated =
    angle === 0 ? worldPoint : unrotatePoint(worldPoint, boundsCenter(bounds), angle);
  return {
    x: unrotated.x - bounds.x,
    y: unrotated.y - bounds.y
  };
}

/**
 * Convert a local-space point (relative to `(bounds.x, bounds.y)`) into scene space,
 * applying `angle` around `boundsCenter(bounds)`.
 */
export function toWorldPoint(localPoint: Point, bounds: Bounds, angle = 0): Point {
  const shifted = {
    x: localPoint.x + bounds.x,
    y: localPoint.y + bounds.y
  };
  return angle === 0 ? shifted : rotatePoint(shifted, boundsCenter(bounds), angle);
}

export function normalizeBounds(x1: number, y1: number, x2: number, y2: number): Bounds {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  return {
    x,
    y,
    width: Math.max(x1, x2) - x,
    height: Math.max(y1, y2) - y
  };
}

export function boundsFromPoints(points: readonly Point[]): Bounds {
  if (points.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let minX = points[0].x;
  let minY = points[0].y;
  let maxX = points[0].x;
  let maxY = points[0].y;
  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY
  };
}

export function unionBounds(items: readonly Bounds[]): Bounds | undefined {
  if (items.length === 0) return undefined;
  let minX = items[0].x;
  let minY = items[0].y;
  let maxX = items[0].x + items[0].width;
  let maxY = items[0].y + items[0].height;
  for (let i = 1; i < items.length; i += 1) {
    const item = items[i];
    if (item.x < minX) minX = item.x;
    if (item.y < minY) minY = item.y;
    if (item.x + item.width > maxX) maxX = item.x + item.width;
    if (item.y + item.height > maxY) maxY = item.y + item.height;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY
  };
}

export function expandBounds(bounds: Bounds, padding: number): Bounds {
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: Math.max(0, bounds.width + padding * 2),
    height: Math.max(0, bounds.height + padding * 2)
  };
}

export function translateBounds(bounds: Bounds, dx: number, dy: number): Bounds {
  return {
    x: bounds.x + dx,
    y: bounds.y + dy,
    width: bounds.width,
    height: bounds.height
  };
}

export function boundsContainsPoint(bounds: Bounds, p: Point, tolerance = 0): boolean {
  return (
    p.x >= bounds.x - tolerance &&
    p.x <= bounds.x + bounds.width + tolerance &&
    p.y >= bounds.y - tolerance &&
    p.y <= bounds.y + bounds.height + tolerance
  );
}

export function boundsContainsBounds(outer: Bounds, inner: Bounds): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return (
    a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y
  );
}

/** Axis-aligned bounding box of `bounds` after rotating around its centre by `angle` radians. */
export function rotatedBounds(bounds: Bounds, angle: number): Bounds {
  if (angle === 0) return { ...bounds };
  const center = boundsCenter(bounds);
  const corners: Point[] = [
    { x: bounds.x, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
    { x: bounds.x, y: bounds.y + bounds.height }
  ];
  return boundsFromPoints(corners.map(corner => rotatePoint(corner, center, angle)));
}
