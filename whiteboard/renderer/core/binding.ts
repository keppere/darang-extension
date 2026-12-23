import { clamp } from '@shared/utils/math';
import type {
  BindingAxis,
  BindingMode,
  ElementBinding,
  WhiteboardElement
} from '@ext/whiteboard/shared/format';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  boundsCenter,
  boundsFromPoints,
  distanceBetween,
  distanceToSegment,
  toLocalPoint,
  toWorldPoint,
  type Bounds,
  type Outline,
  type Point
} from './geometry';
import { isBaseElement } from './textLayout';

export const DEFAULT_BINDING_GAP = 6;
const EPSILON = 1e-9;

export interface PickBindableTargetOptions {
  excludeIds?: ReadonlySet<string> | readonly string[];
}

export interface BindableTargetHit {
  element: WhiteboardElement;
  definition: ElementDefinition;
  binding: ElementBinding;
  point: Point;
}

export interface ComputeBindingOptions {
  gap?: number;
  mode?: BindingMode;
  fallbackDirection?: Point;
}

export interface ResolveBindingOptions {
  gap?: number;
  fallbackDirection?: Point;
}

function isExcluded(id: string, excludeIds?: ReadonlySet<string> | readonly string[]): boolean {
  if (!excludeIds) return false;
  if (excludeIds instanceof Set) return excludeIds.has(id);
  return (excludeIds as readonly string[]).includes(id);
}

/**
 * Return the element's unrotated `{ x, y, width, height }` box for local-space transforms.
 * Only delegates to `definition.bounds()` when unrotated (`angle === 0`), since built-in
 * `ElementDefinition.bounds()` implementations return scene-space rotated AABBs.
 */
export function getElementUnrotatedBox(
  element: WhiteboardElement,
  definition?: ElementDefinition
): Bounds {
  if ((element.angle ?? 0) === 0 && definition && isBaseElement(element)) {
    return definition.bounds(element);
  }
  return {
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height
  };
}

function getFallbackOutline(box: Bounds): Outline {
  return {
    kind: 'roundedRect',
    x: 0,
    y: 0,
    width: box.width,
    height: box.height,
    radius: 0
  };
}

function getElementOutline(element: WhiteboardElement, definition: ElementDefinition): Outline {
  if (definition.outline && isBaseElement(element)) {
    return definition.outline(element);
  }
  return getFallbackOutline(getElementUnrotatedBox(element, definition));
}

function getOutlineCenter(outline: Outline): Point {
  switch (outline.kind) {
    case 'ellipse':
      return { x: outline.cx, y: outline.cy };
    case 'roundedRect':
      return { x: outline.x + outline.width / 2, y: outline.y + outline.height / 2 };
    case 'polygon': {
      if (outline.points.length === 0) return { x: 0, y: 0 };
      return boundsCenter(boundsFromPoints(outline.points));
    }
    default: {
      const exhaustive: never = outline;
      throw new Error(`Unsupported outline kind: ${String(exhaustive)}`);
    }
  }
}

function isPointInPolygon(p: Point, points: readonly Point[]): boolean {
  if (points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i].x;
    const yi = points[i].y;
    const xj = points[j].x;
    const yj = points[j].y;

    const intersects = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distanceToPolygonBoundary(p: Point, points: readonly Point[]): number {
  if (points.length === 0) return Infinity;
  if (points.length === 1) return distanceBetween(p, points[0]);
  let minDist = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const next = points[(i + 1) % points.length];
    const dist = distanceToSegment(p, points[i], next);
    if (dist < minDist) minDist = dist;
  }
  return minDist;
}

function distanceToEllipseBoundary(
  p: Point,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): { inside: boolean; distance: number } {
  if (rx <= 0 && ry <= 0) {
    return { inside: false, distance: distanceBetween(p, { x: cx, y: cy }) };
  }
  if (rx <= 0) {
    return {
      inside: false,
      distance: distanceToSegment(p, { x: cx, y: cy - ry }, { x: cx, y: cy + ry })
    };
  }
  if (ry <= 0) {
    return {
      inside: false,
      distance: distanceToSegment(p, { x: cx - rx, y: cy }, { x: cx + rx, y: cy })
    };
  }

  const dx = Math.abs(p.x - cx);
  const dy = Math.abs(p.y - cy);
  const norm = Math.hypot(dx / rx, dy / ry);
  const inside = norm <= 1;

  if (dx === 0 && dy === 0) {
    return { inside: true, distance: Math.min(rx, ry) };
  }

  let theta = Math.atan2(dy * rx, dx * ry);
  theta = clamp(theta, 0, Math.PI / 2);

  const cDiff = rx * rx - ry * ry;
  for (let iter = 0; iter < 5; iter += 1) {
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const f = cDiff * cos * sin - dx * rx * sin + dy * ry * cos;
    const fp = cDiff * (cos * cos - sin * sin) - dx * rx * cos - dy * ry * sin;
    if (Math.abs(fp) < EPSILON) break;
    theta = clamp(theta - f / fp, 0, Math.PI / 2);
  }

  const closestX = rx * Math.cos(theta);
  const closestY = ry * Math.sin(theta);
  return {
    inside,
    distance: Math.hypot(dx - closestX, dy - closestY)
  };
}

function measurePointToOutline(
  localPoint: Point,
  outline: Outline
): { inside: boolean; distance: number } {
  switch (outline.kind) {
    case 'roundedRect': {
      const hw = outline.width / 2;
      const hh = outline.height / 2;
      const cx = outline.x + hw;
      const cy = outline.y + hh;
      const r = clamp(outline.radius, 0, Math.min(hw, hh));
      const qx = Math.abs(localPoint.x - cx) - (hw - r);
      const qy = Math.abs(localPoint.y - cy) - (hh - r);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      return { inside: sdf <= 0, distance: Math.abs(sdf) };
    }
    case 'ellipse':
      return distanceToEllipseBoundary(localPoint, outline.cx, outline.cy, outline.rx, outline.ry);
    case 'polygon': {
      const inside = isPointInPolygon(localPoint, outline.points);
      const distance = distanceToPolygonBoundary(localPoint, outline.points);
      return { inside, distance };
    }
    default: {
      const exhaustive: never = outline;
      throw new Error(`Unsupported outline kind: ${String(exhaustive)}`);
    }
  }
}

function normalizeUnitVector(dx: number, dy: number, fallback: Point): Point {
  const len = Math.hypot(dx, dy);
  if (len > EPSILON) {
    return { x: dx / len, y: dy / len };
  }
  const fbLen = Math.hypot(fallback.x, fallback.y);
  if (fbLen > EPSILON) {
    return { x: fallback.x / fbLen, y: fallback.y / fbLen };
  }
  return { x: 1, y: 0 };
}

function rayIntersectRoundedRect(
  outline: Extract<Outline, { kind: 'roundedRect' }>,
  dir: Point
): number {
  const hw = outline.width / 2;
  const hh = outline.height / 2;
  if (hw <= 0 && hh <= 0) return 0;

  const adx = Math.abs(dir.x);
  const ady = Math.abs(dir.y);
  if (hw <= 0) return ady > EPSILON ? hh / ady : 0;
  if (hh <= 0) return adx > EPSILON ? hw / adx : 0;

  const tx = adx > EPSILON ? hw / adx : Infinity;
  const ty = ady > EPSILON ? hh / ady : Infinity;
  const tBox = Math.min(tx, ty);
  const r = clamp(outline.radius, 0, Math.min(hw, hh));
  if (r <= 0) return tBox;

  const px = tBox * adx;
  const py = tBox * ady;
  const hx = hw - r;
  const hy = hh - r;
  if (px <= hx || py <= hy) {
    return tBox;
  }

  const b = adx * hx + ady * hy;
  const c = hx * hx + hy * hy - r * r;
  return b + Math.sqrt(Math.max(0, b * b - c));
}

function rayIntersectEllipse(outline: Extract<Outline, { kind: 'ellipse' }>, dir: Point): number {
  const { rx, ry } = outline;
  if (rx <= 0 && ry <= 0) return 0;
  if (rx <= 0) return Math.abs(dir.x) < EPSILON ? ry : 0;
  if (ry <= 0) return Math.abs(dir.y) < EPSILON ? rx : 0;
  const invLen = Math.hypot(dir.x / rx, dir.y / ry);
  return invLen > EPSILON ? 1 / invLen : 0;
}

function rayIntersectPolygon(
  outline: Extract<Outline, { kind: 'polygon' }>,
  center: Point,
  dir: Point
): number {
  const { points } = outline;
  if (points.length === 0) return 0;
  if (points.length === 1) return distanceBetween(center, points[0]);

  let bestT = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const fx = a.x - center.x;
    const fy = a.y - center.y;
    const denom = dir.x * ey - dir.y * ex;
    if (Math.abs(denom) < EPSILON) continue;

    const t = (fx * ey - fy * ex) / denom;
    const u = (fx * dir.y - fy * dir.x) / denom;
    if (t >= -1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      const clampedT = Math.max(0, t);
      if (clampedT < bestT) bestT = clampedT;
    }
  }

  return Number.isFinite(bestT) ? bestT : 0;
}

function intersectOutlineRay(outline: Outline, center: Point, dir: Point): Point {
  let distance = 0;
  switch (outline.kind) {
    case 'roundedRect':
      distance = rayIntersectRoundedRect(outline, dir);
      break;
    case 'ellipse':
      distance = rayIntersectEllipse(outline, dir);
      break;
    case 'polygon':
      distance = rayIntersectPolygon(outline, center, dir);
      break;
    default: {
      const exhaustive: never = outline;
      throw new Error(`Unsupported outline kind: ${String(exhaustive)}`);
    }
  }

  return {
    x: center.x + dir.x * distance,
    y: center.y + dir.y * distance
  };
}

function normalizeAnchorInBox(localPoint: Point, box: Bounds): [number, number] {
  const ax = box.width > 0 ? localPoint.x / box.width : 0.5;
  const ay = box.height > 0 ? localPoint.y / box.height : 0.5;

  if (ax >= 0 && ax <= 1 && ay >= 0 && ay <= 1) {
    return [ax === 0 ? 0 : ax, ay === 0 ? 0 : ay];
  }

  // Project outside points onto the [0, 1]^2 box along the ray from [0.5, 0.5] so ray angle is exact.
  const dx = ax - 0.5;
  const dy = ay - 0.5;
  const tx = Math.abs(dx) > EPSILON ? 0.5 / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > EPSILON ? 0.5 / Math.abs(dy) : Infinity;
  const t = Math.min(1, tx, ty);

  return [clamp(0.5 + dx * t, 0, 1), clamp(0.5 + dy * t, 0, 1)];
}

/**
 * Compute the world-space axis (`horizontal` or `vertical`) an elbow arrow leaves a bound target
 * from its unrotated normalized `[0..1, 0..1]` anchor and `angle` (radians).
 */
export function computeBindingAxis(
  anchor: readonly [number, number],
  angle = 0
): BindingAxis | undefined {
  const dx = anchor[0] - 0.5;
  const dy = anchor[1] - 0.5;
  if (Math.abs(dx) <= EPSILON && Math.abs(dy) <= EPSILON) {
    return undefined;
  }
  const localHorizontal = Math.abs(dx) >= Math.abs(dy);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const wx = localHorizontal ? cos : -sin;
  const wy = localHorizontal ? sin : cos;
  return Math.abs(wx) >= Math.abs(wy) ? 'horizontal' : 'vertical';
}

/**
 * Compute an `ElementBinding` for `worldPoint` relative to `target`.
 * Points deep inside the outline bind with `'inside'`; points near or just outside the
 * outline bind with `'orbit'`. Degenerate zero-sized boxes remain finite and safe.
 */
export function computeBinding(
  target: WhiteboardElement,
  definition: ElementDefinition,
  worldPoint: Point,
  tolerance: number,
  options: ComputeBindingOptions = {}
): ElementBinding {
  const box = getElementUnrotatedBox(target, definition);
  const angle = target.angle ?? 0;
  const localPoint = toLocalPoint(worldPoint, box, angle);
  const anchor = normalizeAnchorInBox(localPoint, box);

  let mode: BindingMode;
  if (options.mode) {
    mode = options.mode;
  } else {
    const outline = getElementOutline(target, definition);
    const { inside, distance } = measurePointToOutline(localPoint, outline);
    const minDim = Math.min(box.width, box.height);
    const edgeBand = Math.min(Math.max(0, tolerance), minDim * 0.25);
    mode = inside && distance > edgeBand ? 'inside' : 'orbit';
  }

  const axis = computeBindingAxis(anchor, angle);
  return {
    elementId: target.id,
    anchor,
    mode,
    ...(axis !== undefined ? { axis } : {})
  };
}

/**
 * Compute the scene-space endpoint position for `binding` on `target`.
 * - `'inside'` pins the normalized anchor directly inside the target's unrotated local box.
 * - `'orbit'` traces the ray from the outline center toward the anchor and stops `gap` units past the outline.
 */
export function resolveBindingPoint(
  target: WhiteboardElement,
  definition: ElementDefinition,
  binding: ElementBinding,
  options: ResolveBindingOptions = {}
): Point {
  const box = getElementUnrotatedBox(target, definition);
  const angle = target.angle ?? 0;
  const ax = clamp(Number.isFinite(binding.anchor[0]) ? binding.anchor[0] : 0.5, 0, 1);
  const ay = clamp(Number.isFinite(binding.anchor[1]) ? binding.anchor[1] : 0.5, 0, 1);
  const anchorLocal: Point = {
    x: ax * box.width,
    y: ay * box.height
  };

  if (binding.mode === 'inside') {
    return toWorldPoint(anchorLocal, box, angle);
  }

  const outline = getElementOutline(target, definition);
  const center = getOutlineCenter(outline);
  const gap = Math.max(0, options.gap ?? DEFAULT_BINDING_GAP);
  const fallbackDir = options.fallbackDirection ?? { x: 1, y: 0 };
  const dir = normalizeUnitVector(anchorLocal.x - center.x, anchorLocal.y - center.y, fallbackDir);
  const hitOnOutline = intersectOutlineRay(outline, center, dir);
  const orbitLocal: Point = {
    x: hitOnOutline.x + dir.x * gap,
    y: hitOnOutline.y + dir.y * gap
  };

  return toWorldPoint(orbitLocal, box, angle);
}

/**
 * Pick the topmost bindable target element near `worldPoint` within `tolerance` scene units.
 * Respects `excludeIds` so an element cannot bind to itself.
 */
export function pickBindableTarget(
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry,
  worldPoint: Point,
  tolerance: number,
  options: PickBindableTargetOptions = {}
): BindableTargetHit | undefined {
  if (!Number.isFinite(worldPoint.x) || !Number.isFinite(worldPoint.y)) return undefined;
  const safeTolerance = Number.isFinite(tolerance) ? Math.max(0, tolerance) : 0;

  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    if (isExcluded(el.id, options.excludeIds)) continue;

    const def = registry.get(el.type);
    if (!def || !def.capabilities.bindable) continue;

    const box = getElementUnrotatedBox(el, def);
    const angle = el.angle ?? 0;
    const localPoint = toLocalPoint(worldPoint, box, angle);

    let isHit: boolean;
    if (def.outline && isBaseElement(el)) {
      const { inside, distance } = measurePointToOutline(localPoint, def.outline(el));
      isHit = inside || distance <= safeTolerance;
    } else if (isBaseElement(el)) {
      isHit = def.hitTest(el, worldPoint, safeTolerance);
    } else {
      isHit = false;
    }

    if (!isHit) continue;

    const binding = computeBinding(el, def, worldPoint, safeTolerance);
    const point = resolveBindingPoint(el, def, binding);
    return {
      element: el,
      definition: def,
      binding,
      point
    };
  }

  return undefined;
}
