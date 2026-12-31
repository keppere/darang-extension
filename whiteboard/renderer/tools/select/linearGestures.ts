import type {
  ArrowElement,
  BaseElement,
  ElementBinding,
  LinearPathType,
  PointTuple,
  WhiteboardElement
} from '@ext/whiteboard/shared/format';
import {
  computeBindingAxis,
  pickBindableTarget,
  resolveBindingPoint
} from '@ext/whiteboard/renderer/core/binding';
import {
  isPrimaryModifier,
  type EditorContext,
  type ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';
import {
  boundsCenter,
  distanceToSegment,
  pointFromTuple,
  pointToTuple,
  toLocalPoint,
  type Point
} from '@ext/whiteboard/renderer/core/geometry';
import {
  isBaseElement,
  replaceElementsInScene,
  roundElementCoords
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  normalizeWorldPoints,
  snapPointTo15Degrees
} from '@ext/whiteboard/renderer/elements/shared/linear';
import {
  computeElbowPoints,
  resolveLinearPathType,
  simplifyOrthogonalPolyline
} from '@ext/whiteboard/renderer/elements/shared/linearPath';
import type { ElementDefinition, EndpointHandle } from '@ext/whiteboard/renderer/elements/types';
import {
  DEFAULT_BINDING_TOLERANCE_PX,
  createContextElementLookup,
  resolveElementDef
} from '../helpers';
import type { Gesture } from '../types';
import { createFollowerDrafts } from './followerDrafts';

const STRAIGHTEN_THRESHOLD_PX = 6;
const DIRECTION_EPSILON = 1e-6;

type LinearElementWithPoints = BaseElement & {
  points: PointTuple[];
  pathType?: LinearPathType;
  startBinding?: ElementBinding;
  endBinding?: ElementBinding;
};

export function hasLinearPoints(
  el: WhiteboardElement
): el is WhiteboardElement & { points: PointTuple[] } {
  return 'points' in el && Array.isArray(el.points) && el.points.length >= 2;
}

function toWorldPoints(el: Pick<LinearElementWithPoints, 'x' | 'y' | 'points'>): Point[] {
  return el.points.map(([px, py]) => ({ x: el.x + px, y: el.y + py }));
}

function buildNormalizedLinearElement(
  target: LinearElementWithPoints,
  worldPoints: readonly Point[]
): LinearElementWithPoints {
  const normalized = normalizeWorldPoints(worldPoints);
  return {
    ...target,
    x: normalized.x,
    y: normalized.y,
    width: normalized.width,
    height: normalized.height,
    points: normalized.points
  };
}

function linearGeometryEqual(a: LinearElementWithPoints, b: LinearElementWithPoints): boolean {
  if (
    Math.abs(a.x - b.x) > DIRECTION_EPSILON ||
    Math.abs(a.y - b.y) > DIRECTION_EPSILON ||
    a.points.length !== b.points.length
  ) {
    return false;
  }
  for (let i = 0; i < a.points.length; i += 1) {
    if (
      Math.abs(a.points[i][0] - b.points[i][0]) > DIRECTION_EPSILON ||
      Math.abs(a.points[i][1] - b.points[i][1]) > DIRECTION_EPSILON
    ) {
      return false;
    }
  }
  return true;
}

function worldRoutesEqual(a: readonly Point[], b: readonly Point[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      Math.abs(a[i].x - b[i].x) > DIRECTION_EPSILON ||
      Math.abs(a[i].y - b[i].y) > DIRECTION_EPSILON
    ) {
      return false;
    }
  }
  return true;
}

function computeDraftOrbitFallback(
  arrow: ArrowElement,
  side: 'start' | 'end',
  target: WhiteboardElement,
  targetDef: ElementDefinition
): Point | undefined {
  const targetBox =
    (target.angle ?? 0) === 0 && isBaseElement(target)
      ? targetDef.bounds(target)
      : { x: target.x, y: target.y, width: target.width, height: target.height };
  const angle = target.angle ?? 0;
  const center = boundsCenter({ x: 0, y: 0, width: targetBox.width, height: targetBox.height });
  const indices: number[] = [];
  if (side === 'start') {
    for (let i = 1; i < arrow.points.length; i += 1) indices.push(i);
  } else {
    for (let i = arrow.points.length - 2; i >= 0; i -= 1) indices.push(i);
  }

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

/** Update a bound arrow's endpoints and binding axes during a live target drag. */
export function updateBoundArrowDraft(
  arrow: ArrowElement,
  arrowDef: ElementDefinition,
  drafts: ReadonlyMap<string, WhiteboardElement>,
  movingIds: ReadonlySet<string>,
  ctx: EditorContext,
  fallbackElements: ElementRegistry
): ArrowElement {
  let nextArrow: ArrowElement = arrow;
  const sides: Array<'start' | 'end'> = ['start', 'end'];

  for (const side of sides) {
    const binding = side === 'start' ? nextArrow.startBinding : nextArrow.endBinding;
    if (!binding || !movingIds.has(binding.elementId)) continue;
    const target = drafts.get(binding.elementId);
    if (!target) continue;
    const targetDef = resolveElementDef(ctx, target.type, fallbackElements);
    if (!targetDef || !targetDef.capabilities.bindable) continue;

    const axis = computeBindingAxis(binding.anchor, target.angle ?? 0);
    const refreshedBinding: ElementBinding = { ...binding };
    if (axis !== undefined) {
      refreshedBinding.axis = axis;
    } else {
      delete refreshedBinding.axis;
    }

    const fallbackDirection = computeDraftOrbitFallback(nextArrow, side, target, targetDef);
    const targetPoint = resolveBindingPoint(target, targetDef, refreshedBinding, {
      fallbackDirection
    });
    if (!isBaseElement(nextArrow)) continue;
    nextArrow = arrowDef.resize(
      nextArrow,
      { kind: 'endpoint', handle: side, point: targetPoint, binding: refreshedBinding },
      { measureText: ctx.measureText }
    ) as ArrowElement;
  }

  return nextArrow;
}

/** Drag gesture for an endpoint (`start` or `end`) of a linear element. */
export function createEndpointResizeGesture(
  ctx: EditorContext,
  target: WhiteboardElement,
  def: ElementDefinition,
  handle: EndpointHandle,
  downEvent: ScenePointerEvent,
  fallbackElements: ElementRegistry
): Gesture {
  const lookup = createContextElementLookup(ctx, fallbackElements);
  const supportsBinding = target.type === 'arrow';
  const draftsOf = createFollowerDrafts(ctx, fallbackElements);
  let latestEvent = downEvent;

  const computeResized = (
    event: ScenePointerEvent,
    showHighlight: boolean
  ): WhiteboardElement | undefined => {
    if (!isBaseElement(target)) return undefined;

    let queryPoint = event.point;
    if (event.modifiers.shift && hasLinearPoints(target)) {
      const anchorTuple =
        handle === 'start' ? target.points[1] : target.points[target.points.length - 2];
      const anchorWorld = { x: target.x + anchorTuple[0], y: target.y + anchorTuple[1] };
      queryPoint = snapPointTo15Degrees(anchorWorld, event.point);
    }

    const tolerance = DEFAULT_BINDING_TOLERANCE_PX / ctx.getViewport().zoom;
    const hit =
      supportsBinding && !event.modifiers.shift && !isPrimaryModifier(event.modifiers)
        ? pickBindableTarget(ctx.getElements(), lookup, queryPoint, tolerance, {
            excludeIds: [target.id]
          })
        : undefined;

    if (showHighlight) {
      ctx.setBindingHighlight(
        hit ? { elementId: hit.element.id, point: hit.point, mode: hit.binding.mode } : undefined
      );
    }

    const endpointPoint = hit ? hit.point : queryPoint;
    return def.resize(
      target,
      {
        kind: 'endpoint',
        handle,
        point: endpointPoint,
        binding: hit?.binding,
        snapAngle: false
      },
      { measureText: ctx.measureText }
    );
  };

  return {
    move(moveEvent) {
      latestEvent = moveEvent;
      const draft = computeResized(moveEvent, true);
      if (draft) {
        ctx.setDraftElements(draftsOf([draft]));
      }
    },
    modifiersChanged(modifiers) {
      latestEvent = { ...latestEvent, modifiers };
      const draft = computeResized(latestEvent, true);
      if (draft) {
        ctx.setDraftElements(draftsOf([draft]));
      }
    },
    up(upEvent) {
      ctx.setDraftElements(undefined);
      ctx.setBindingHighlight(undefined);
      const changed =
        upEvent.point.x !== downEvent.point.x || upEvent.point.y !== downEvent.point.y;
      if (!changed) return;
      const resized = computeResized(upEvent, false);
      if (!resized) return;
      const committed = roundElementCoords(resized);
      ctx.commit(
        scene => replaceElementsInScene(scene, new Map([[target.id, committed]])),
        'Resize endpoint'
      );
    },
    cancel() {
      ctx.setDraftElements(undefined);
      ctx.setBindingHighlight(undefined);
    }
  };
}

/**
 * Drag gesture for moving or removing an existing interior control point (`1..N-2`)
 * of a `sharp` or `curved` linear element.
 */
export function createInteriorPointGesture(
  ctx: EditorContext,
  target: WhiteboardElement,
  pointIndex: number,
  downEvent: ScenePointerEvent,
  fallbackElements: ElementRegistry
): Gesture | null {
  if (!isBaseElement(target) || !hasLinearPoints(target)) return null;
  if (pointIndex <= 0 || pointIndex >= target.points.length - 1) return null;

  const linearTarget = target as LinearElementWithPoints;
  if (resolveLinearPathType(linearTarget) === 'elbow') return null;

  const worldPoints = toWorldPoints(linearTarget);
  const prevNeighbor = worldPoints[pointIndex - 1];
  const nextNeighbor = worldPoints[pointIndex + 1];
  const draftsOf = createFollowerDrafts(ctx, fallbackElements);
  let hasMoved = false;

  return {
    move(moveEvent) {
      if (
        !hasMoved &&
        moveEvent.point.x === downEvent.point.x &&
        moveEvent.point.y === downEvent.point.y
      ) {
        return;
      }
      hasMoved = true;
      const nextWorld = worldPoints.map((pt, idx) => (idx === pointIndex ? moveEvent.point : pt));
      ctx.setDraftElements(draftsOf([buildNormalizedLinearElement(linearTarget, nextWorld)]));
    },
    modifiersChanged() {},
    up(upEvent) {
      ctx.setDraftElements(undefined);
      const moved =
        hasMoved || upEvent.point.x !== downEvent.point.x || upEvent.point.y !== downEvent.point.y;
      if (!moved) return;

      const thresholdScene = STRAIGHTEN_THRESHOLD_PX / Math.max(ctx.getViewport().zoom, 1e-6);
      const shouldRemove =
        distanceToSegment(upEvent.point, prevNeighbor, nextNeighbor) <= thresholdScene;
      const nextWorld = shouldRemove
        ? worldPoints.filter((_, idx) => idx !== pointIndex)
        : worldPoints.map((pt, idx) => (idx === pointIndex ? upEvent.point : pt));

      const committed = roundElementCoords(buildNormalizedLinearElement(linearTarget, nextWorld));
      ctx.commit(
        scene => replaceElementsInScene(scene, new Map([[linearTarget.id, committed]])),
        shouldRemove ? 'Remove point' : 'Move point'
      );
    },
    cancel() {
      ctx.setDraftElements(undefined);
    }
  };
}

function createSharpOrCurvedMiddleGesture(
  ctx: EditorContext,
  linearTarget: LinearElementWithPoints,
  segmentIndex: number,
  downEvent: ScenePointerEvent,
  fallbackElements: ElementRegistry
): Gesture | null {
  const worldPoints = toWorldPoints(linearTarget);
  const prevNeighbor = worldPoints[segmentIndex];
  const nextNeighbor = worldPoints[segmentIndex + 1];
  if (!prevNeighbor || !nextNeighbor) return null;

  const draftsOf = createFollowerDrafts(ctx, fallbackElements);
  let hasMoved = false;
  const insertAt = (pt: Point): Point[] => [
    ...worldPoints.slice(0, segmentIndex + 1),
    pt,
    ...worldPoints.slice(segmentIndex + 1)
  ];

  return {
    move(moveEvent) {
      if (
        !hasMoved &&
        moveEvent.point.x === downEvent.point.x &&
        moveEvent.point.y === downEvent.point.y
      ) {
        return;
      }
      hasMoved = true;
      ctx.setDraftElements(
        draftsOf([buildNormalizedLinearElement(linearTarget, insertAt(moveEvent.point))])
      );
    },
    modifiersChanged() {},
    up(upEvent) {
      ctx.setDraftElements(undefined);
      const moved =
        hasMoved || upEvent.point.x !== downEvent.point.x || upEvent.point.y !== downEvent.point.y;
      if (!moved) return;

      const thresholdScene = STRAIGHTEN_THRESHOLD_PX / Math.max(ctx.getViewport().zoom, 1e-6);
      if (distanceToSegment(upEvent.point, prevNeighbor, nextNeighbor) <= thresholdScene) {
        return;
      }

      const committed = roundElementCoords(
        buildNormalizedLinearElement(linearTarget, insertAt(upEvent.point))
      );
      ctx.commit(
        scene => replaceElementsInScene(scene, new Map([[linearTarget.id, committed]])),
        'Bend line'
      );
    },
    cancel() {
      ctx.setDraftElements(undefined);
    }
  };
}

function snapCoordToCandidates(
  rawCoord: number,
  candidates: readonly number[],
  thresholdScene: number
): number {
  let best = rawCoord;
  let bestDist = thresholdScene;
  for (const candidate of candidates) {
    const dist = Math.abs(rawCoord - candidate);
    if (dist <= bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function createElbowMiddleGesture(
  ctx: EditorContext,
  linearTarget: LinearElementWithPoints,
  segmentIndex: number,
  downEvent: ScenePointerEvent,
  fallbackElements: ElementRegistry
): Gesture | null {
  const localRoute = computeElbowPoints(linearTarget);
  const worldRoute = localRoute.map(([px, py]) => ({
    x: linearTarget.x + px,
    y: linearTarget.y + py
  }));
  const segA = worldRoute[segmentIndex];
  const segB = worldRoute[segmentIndex + 1];
  if (!segA || !segB) return null;

  const isHorizontal = Math.abs(segA.y - segB.y) <= Math.abs(segA.x - segB.x);
  const autoLocal = computeElbowPoints({
    ...linearTarget,
    points: [linearTarget.points[0], linearTarget.points[linearTarget.points.length - 1]]
  });
  const autoWorld = autoLocal.map(([px, py]) => ({
    x: linearTarget.x + px,
    y: linearTarget.y + py
  }));
  const snapCandidates = isHorizontal
    ? [...worldRoute.map(p => p.y), ...autoWorld.map(p => p.y)]
    : [...worldRoute.map(p => p.x), ...autoWorld.map(p => p.x)];

  const buildShiftedRoute = (coord: number): Point[] => {
    const shifted: Point[] = [...worldRoute.slice(0, segmentIndex)];
    const aMoved = isHorizontal ? { x: segA.x, y: coord } : { x: coord, y: segA.y };
    const bMoved = isHorizontal ? { x: segB.x, y: coord } : { x: coord, y: segB.y };

    if (segmentIndex === 0) {
      shifted.push(worldRoute[0], aMoved);
    } else {
      shifted.push(aMoved);
    }
    shifted.push(bMoved);
    if (segmentIndex + 1 === worldRoute.length - 1) {
      shifted.push(worldRoute[worldRoute.length - 1]);
    }
    shifted.push(...worldRoute.slice(segmentIndex + 2));

    return simplifyOrthogonalPolyline(shifted.map(pointToTuple)).map(pointFromTuple);
  };

  const draftsOf = createFollowerDrafts(ctx, fallbackElements);
  let hasMoved = false;

  return {
    move(moveEvent) {
      if (
        !hasMoved &&
        moveEvent.point.x === downEvent.point.x &&
        moveEvent.point.y === downEvent.point.y
      ) {
        return;
      }
      hasMoved = true;
      const coord = isHorizontal ? moveEvent.point.y : moveEvent.point.x;
      const nextWorld = buildShiftedRoute(coord);
      ctx.setDraftElements(draftsOf([buildNormalizedLinearElement(linearTarget, nextWorld)]));
    },
    modifiersChanged() {},
    up(upEvent) {
      ctx.setDraftElements(undefined);
      const moved =
        hasMoved || upEvent.point.x !== downEvent.point.x || upEvent.point.y !== downEvent.point.y;
      if (!moved) return;

      const thresholdScene = STRAIGHTEN_THRESHOLD_PX / Math.max(ctx.getViewport().zoom, 1e-6);
      const rawCoord = isHorizontal ? upEvent.point.y : upEvent.point.x;
      const snappedCoord = snapCoordToCandidates(rawCoord, snapCandidates, thresholdScene);
      const nextRoute = buildShiftedRoute(snappedCoord);
      const matchesAuto = worldRoutesEqual(nextRoute, autoWorld);
      const finalWorld = matchesAuto
        ? [worldRoute[0], worldRoute[worldRoute.length - 1]]
        : nextRoute;

      const committed = roundElementCoords(buildNormalizedLinearElement(linearTarget, finalWorld));
      if (linearGeometryEqual(committed, linearTarget)) return;

      ctx.commit(
        scene => replaceElementsInScene(scene, new Map([[linearTarget.id, committed]])),
        matchesAuto ? 'Straighten line' : 'Bend line'
      );
    },
    cancel() {
      ctx.setDraftElements(undefined);
    }
  };
}

/**
 * Drag gesture for bending a linear element from a segment middle handle:
 * inserts a point for `sharp`/`curved`, or slides the segment orthogonally for `elbow`.
 */
export function createMiddleBendGesture(
  ctx: EditorContext,
  target: WhiteboardElement,
  segmentIndex: number,
  downEvent: ScenePointerEvent,
  fallbackElements: ElementRegistry
): Gesture | null {
  if (!isBaseElement(target) || !hasLinearPoints(target)) return null;
  const linearTarget = target as LinearElementWithPoints;
  if (resolveLinearPathType(linearTarget) === 'elbow') {
    return createElbowMiddleGesture(ctx, linearTarget, segmentIndex, downEvent, fallbackElements);
  }
  return createSharpOrCurvedMiddleGesture(
    ctx,
    linearTarget,
    segmentIndex,
    downEvent,
    fallbackElements
  );
}
