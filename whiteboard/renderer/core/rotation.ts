import type {
  ArrowElement,
  BaseElement,
  LinearPathType,
  PointTuple,
  TextElement,
  WhiteboardElement
} from '@ext/whiteboard/shared/format';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { normalizeWorldPoints } from '@ext/whiteboard/renderer/elements/shared/linear';
import { resolveLinearPathType } from '@ext/whiteboard/renderer/elements/shared/linearPath';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { computeBindingAxis, resolveBindingPoint } from './binding';
import type { MeasureEnv } from './drawOps';
import {
  boundsCenter,
  rotatePoint,
  toLocalPoint,
  unionBounds,
  type Bounds,
  type Point
} from './geometry';
import {
  getElementBounds,
  isBaseElement,
  isBoundLabelElement,
  roundElementCoords,
  unbindArrowIfTargetsNotMoved
} from './sceneHelpers';
import { computeArrowPointAtPosition } from './textLayout';
import { getRenderedLinearPoints } from '@ext/whiteboard/renderer/elements/shared/linearPath';

export const TWO_PI = Math.PI * 2;
export const ROTATION_SNAP_STEP_RAD = Math.PI / 12;
const RIGHT_ANGLE_RAD = Math.PI / 2;
const ANGLE_EPSILON = 1e-12;
const ORTHOGONAL_TOLERANCE = 1e-6;
const DIRECTION_EPSILON = 1e-6;

export interface RotationFrame {
  readonly bounds: Bounds;
  readonly angle: number;
}

type LinearWithPoints = BaseElement & {
  points: PointTuple[];
  pathType?: LinearPathType;
};

function hasLinearPoints(el: WhiteboardElement): el is LinearWithPoints {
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

function isArrowWithPoints(el: WhiteboardElement): el is ArrowElement {
  return el.type === 'arrow' && hasLinearPoints(el);
}

function isArrowLabel(el: WhiteboardElement): el is TextElement & { containerId: string } {
  return (
    el.type === 'text' &&
    isBoundLabelElement(el) &&
    'labelPosition' in el &&
    typeof el.labelPosition === 'number'
  );
}

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

/** Normalize an angle in radians into `[0, 2π)`. */
export function normalizeAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const mod = angle % TWO_PI;
  const normalized = mod < 0 ? mod + TWO_PI : mod;
  if (Math.abs(normalized) < ANGLE_EPSILON || Math.abs(normalized - TWO_PI) < ANGLE_EPSILON) {
    return 0;
  }
  return normalized;
}

/** Snap an angle in radians to the nearest 15-degree (`π/12`) increment. */
export function snapAngleTo15Degrees(angle: number): number {
  return Math.round(angle / ROTATION_SNAP_STEP_RAD) * ROTATION_SNAP_STEP_RAD;
}

/** Return true when `delta` is a multiple of 90 degrees within `tolerance`. */
export function isMultipleOf90Degrees(delta: number, tolerance = ORTHOGONAL_TOLERANCE): boolean {
  const quarterTurns = Math.round(delta / RIGHT_ANGLE_RAD);
  return Math.abs(delta - quarterTurns * RIGHT_ANGLE_RAD) <= tolerance;
}

/**
 * Return true when the selection supports rotation via the rotation handle:
 * - any multi-selection of known elements
 * - any single known box element
 * - any single known 3+ point non-elbow linear element
 * Straight 2-point lines/arrows, elbow lines/arrows, and unsupported elements return false.
 */
export function canRotateSelection(
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry
): boolean {
  if (elements.length === 0) return false;
  for (const el of elements) {
    const def = registry.get(el.type);
    if (!def || !isBaseElement(el)) return false;
  }

  if (elements.length === 1) {
    const el = elements[0];
    const def = registry.require(el.type);
    if (def.capabilities.handles === 'endpoints') {
      if (!hasLinearPoints(el)) return false;
      if (resolveLinearPathType(el) === 'elbow') return false;
      return el.points.length >= 3;
    }
  }

  return true;
}

/** Compute the selection frame (`{ bounds, angle }`) whose top-centre hosts the rotation handle. */
export function getSelectionRotationFrame(
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry
): RotationFrame | undefined {
  if (!canRotateSelection(elements, registry)) return undefined;

  if (elements.length === 1) {
    const el = elements[0];
    const def = registry.require(el.type);
    if (def.capabilities.handles === 'box') {
      return {
        bounds: { x: el.x, y: el.y, width: el.width, height: el.height },
        angle: el.angle ?? 0
      };
    }
    return {
      bounds: getElementBounds(el, def),
      angle: 0
    };
  }

  const combined = unionBounds(elements.map(el => getElementBounds(el, registry.get(el.type))));
  return combined ? { bounds: combined, angle: 0 } : undefined;
}

/**
 * Compute the signed rotation delta from gesture start to `currentPoint`.
 * When `snap` is true, snaps absolute angle for a single box element (`singleBoxAngle !== undefined`)
 * or snaps the delta otherwise.
 */
export function computeRotationDelta(options: {
  center: Point;
  startPointerAngle: number;
  currentPoint: Point;
  snap: boolean;
  singleBoxAngle?: number;
}): number {
  const currentAngle = Math.atan2(
    options.currentPoint.y - options.center.y,
    options.currentPoint.x - options.center.x
  );
  const rawDelta = currentAngle - options.startPointerAngle;
  if (!options.snap) return rawDelta;

  if (options.singleBoxAngle !== undefined) {
    return snapAngleTo15Degrees(options.singleBoxAngle + rawDelta) - options.singleBoxAngle;
  }
  return snapAngleTo15Degrees(rawDelta);
}

/**
 * Rotate a single element around `center` by `delta` radians.
 * Box elements orbit their centre and add `delta` to `angle`; linear elements rotate their points
 * (preserving elbow bends only on 90-degree turns) and keep `angle: 0`.
 */
export function rotateElementAroundCenter(
  el: WhiteboardElement,
  def: ElementDefinition | undefined,
  center: Point,
  delta: number,
  rotatingIds: ReadonlySet<string>
): WhiteboardElement {
  if (!def || !isBaseElement(el)) return el;

  if (def.capabilities.handles === 'endpoints' && hasLinearPoints(el)) {
    const unbound = unbindArrowIfTargetsNotMoved(el, rotatingIds) as LinearWithPoints;
    const worldPoints = unbound.points.map(([px, py]) => ({
      x: unbound.x + px,
      y: unbound.y + py
    }));

    let rotatedWorld: Point[];
    if (resolveLinearPathType(unbound) === 'elbow') {
      if (isMultipleOf90Degrees(delta)) {
        rotatedWorld = worldPoints.map(pt => rotatePoint(pt, center, delta));
      } else {
        rotatedWorld = [
          rotatePoint(worldPoints[0], center, delta),
          rotatePoint(worldPoints[worldPoints.length - 1], center, delta)
        ];
      }
    } else {
      rotatedWorld = worldPoints.map(pt => rotatePoint(pt, center, delta));
    }

    const normalized = normalizeWorldPoints(rotatedWorld);
    const updated: LinearWithPoints = {
      ...unbound,
      x: normalized.x,
      y: normalized.y,
      width: normalized.width,
      height: normalized.height,
      angle: 0,
      points: normalized.points
    };
    return updated as WhiteboardElement;
  }

  const elCenter = boundsCenter({ x: el.x, y: el.y, width: el.width, height: el.height });
  const nextCenter = rotatePoint(elCenter, center, delta);
  return {
    ...el,
    x: cleanZero(nextCenter.x - el.width / 2),
    y: cleanZero(nextCenter.y - el.height / 2),
    angle: normalizeAngle((el.angle ?? 0) + delta)
  };
}

function computeOrbitFallbackForTarget(
  arrow: ArrowElement,
  side: 'start' | 'end',
  target: WhiteboardElement,
  targetDef: ElementDefinition
): Point | undefined {
  const targetBox: Bounds =
    (target.angle ?? 0) === 0 && isBaseElement(target)
      ? targetDef.bounds(target)
      : { x: target.x, y: target.y, width: target.width, height: target.height };
  const angle = target.angle ?? 0;
  const center = boundsCenter({ x: 0, y: 0, width: targetBox.width, height: targetBox.height });
  const indices = side === 'start' ? [1, arrow.points.length - 1] : [arrow.points.length - 2, 0];

  for (const idx of indices) {
    const tuple = arrow.points[idx];
    if (!tuple) continue;
    const worldPt = { x: arrow.x + tuple[0], y: arrow.y + tuple[1] };
    const localPt = toLocalPoint(worldPt, targetBox, angle);
    const dx = localPt.x - center.x;
    const dy = localPt.y - center.y;
    if (Math.hypot(dx, dy) > DIRECTION_EPSILON) {
      return { x: dx, y: dy };
    }
  }
  return undefined;
}

function resolveBoundArrowAgainstTargets(
  arrow: ArrowElement,
  arrowDef: ElementDefinition,
  targetLookup: ReadonlyMap<string, WhiteboardElement>,
  activeTargetIds: ReadonlySet<string>,
  registry: ElementRegistry,
  env: MeasureEnv
): ArrowElement {
  let nextArrow = arrow;
  const sides: Array<'start' | 'end'> = ['start', 'end'];

  for (const side of sides) {
    const binding = side === 'start' ? nextArrow.startBinding : nextArrow.endBinding;
    if (!binding || !activeTargetIds.has(binding.elementId)) continue;
    const target = targetLookup.get(binding.elementId);
    if (!target) continue;
    const targetDef = registry.get(target.type);
    if (!targetDef || !targetDef.capabilities.bindable) continue;

    const axis = computeBindingAxis(binding.anchor, target.angle ?? 0);
    const refreshedBinding = { ...binding };
    if (axis !== undefined) {
      refreshedBinding.axis = axis;
    } else {
      delete refreshedBinding.axis;
    }

    const fallbackDirection = computeOrbitFallbackForTarget(nextArrow, side, target, targetDef);
    const targetPoint = resolveBindingPoint(target, targetDef, refreshedBinding, {
      fallbackDirection
    });
    nextArrow = arrowDef.resize(
      nextArrow,
      { kind: 'endpoint', handle: side, point: targetPoint, binding: refreshedBinding },
      env
    ) as ArrowElement;
  }

  return nextArrow;
}

function updateArrowBoundLabel(
  label: TextElement,
  arrow: ArrowElement,
  env: MeasureEnv
): TextElement {
  const anchor = computeArrowPointAtPosition(
    getRenderedLinearPoints(arrow),
    { x: arrow.x, y: arrow.y },
    label.labelPosition ?? 0.5
  );
  const fixedWidth = !label.autoResize && label.width > 0 ? label.width : undefined;
  const measured = env.measureText({
    text: label.text,
    font: label.font,
    fontSize: label.fontSize,
    lineHeight: label.lineHeight,
    maxWidth: fixedWidth
  });
  const width = fixedWidth ?? measured.width;
  const height = measured.height;
  return {
    ...label,
    x: cleanZero(anchor.x - width / 2),
    y: cleanZero(anchor.y - height / 2),
    width: cleanZero(width),
    height: cleanZero(height)
  };
}

/**
 * Rotate `primaryIds` (and their bound box-container labels) around `center` by `delta`,
 * resolving bound arrow endpoints (both co-selected and external) and updating arrow labels live.
 * Each element is transformed once.
 */
export function buildRotatedSelectionElements(options: {
  allElements: readonly WhiteboardElement[];
  primaryIds: ReadonlySet<string>;
  center: Point;
  delta: number;
  registry: ElementRegistry;
  env: MeasureEnv;
  round?: boolean;
}): Map<string, WhiteboardElement> {
  const { allElements, primaryIds, center, delta, registry, env, round = false } = options;

  const rotatingIds = new Set<string>(primaryIds);
  for (const el of allElements) {
    if (isBoundLabelElement(el) && primaryIds.has(el.containerId) && !isArrowLabel(el)) {
      rotatingIds.add(el.id);
    }
  }

  const rotatedMap = new Map<string, WhiteboardElement>();
  for (const el of allElements) {
    if (!rotatingIds.has(el.id)) continue;
    const def = registry.get(el.type);
    rotatedMap.set(el.id, rotateElementAroundCenter(el, def, center, delta, rotatingIds));
  }

  // Resolve bound ends for arrows inside the selection whose targets also rotated, and for external bound arrows.
  for (const el of allElements) {
    const candidate = rotatedMap.get(el.id) ?? el;
    if (!isArrowWithPoints(candidate)) continue;
    const hasActiveBinding =
      (candidate.startBinding && rotatingIds.has(candidate.startBinding.elementId)) ||
      (candidate.endBinding && rotatingIds.has(candidate.endBinding.elementId));
    if (!hasActiveBinding) continue;

    const arrowDef = registry.get(candidate.type);
    if (!arrowDef) continue;
    const updated = resolveBoundArrowAgainstTargets(
      candidate,
      arrowDef,
      rotatedMap,
      rotatingIds,
      registry,
      env
    );
    if (updated !== candidate || rotatedMap.has(el.id)) {
      rotatedMap.set(el.id, updated);
    }
  }

  // Keep arrow labels positioned along any rotated or binding-updated arrows.
  for (const el of allElements) {
    if (!isArrowLabel(el)) continue;
    const parentArrow = rotatedMap.get(el.containerId);
    if (!parentArrow || !isArrowWithPoints(parentArrow)) continue;
    rotatedMap.set(el.id, updateArrowBoundLabel(el, parentArrow, env));
  }

  if (round) {
    for (const [id, el] of rotatedMap) {
      rotatedMap.set(id, roundElementCoords(el));
    }
  }

  return rotatedMap;
}
