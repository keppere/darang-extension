import type {
  ArrowElement,
  ElementBinding,
  PointTuple,
  WhiteboardElement
} from '@ext/whiteboard/shared/format';
import { pickBindableTarget, type BindableTargetHit } from '@ext/whiteboard/renderer/core/binding';
import {
  isPrimaryModifier,
  type EditorContext,
  type KeyInput,
  type Modifiers,
  type ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';
import { distanceBetween, type Point } from '@ext/whiteboard/renderer/core/geometry';
import { roundElementCoords } from '@ext/whiteboard/renderer/core/sceneHelpers';
import { snapMove, type SnapTarget } from '@ext/whiteboard/renderer/core/snapping';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { snapPointTo15Degrees } from '@ext/whiteboard/renderer/elements/shared/linear';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  DEFAULT_BINDING_TOLERANCE_PX,
  createContextElementLookup,
  createSnapTargetsForContext,
  resolveElementDef
} from './helpers';
import type { Gesture, ToolDefinition } from './types';

export interface LinearToolConfig {
  readonly id: string;
  readonly label: string;
  readonly shortcuts: readonly string[];
  readonly elementType: 'line' | 'arrow';
  readonly elements?: ElementRegistry;
  readonly minDragSize?: number;
}

const DEFAULT_MIN_DRAG_SIZE = 2;
const CLICK_SLOP_PX = 4;
const DISTINCT_POINT_EPSILON = 1e-6;

interface PlacedPoint {
  /** Scene position of this vertex (without end-binding orbit offset for intermediate points). */
  point: Point;
  /** Unsnapped scene position where the pointer was placed, for screen-space click-to-finish checks. */
  checkPoint: Point;
  allowEndBinding: boolean;
}

interface PlacingSession {
  id: string;
  seed: number;
  points: PlacedPoint[];
  startBinding: ElementBinding | undefined;
  lastPointerEvent: ScenePointerEvent;
}

interface LinearToolRuntime {
  readonly elementType: 'line' | 'arrow';
  readonly fallbackElements: ElementRegistry;
  readonly minDragSize: number;
  readonly supportsBinding: boolean;
  placing: PlacingSession | null;
  lastHoverEvent: ScenePointerEvent | undefined;
}

interface ResolvedPoint {
  point: Point;
  snappedNonBoundPoint: Point;
  endHit: BindableTargetHit | undefined;
}

function setBindingHighlightFromHit(ctx: EditorContext, hit: BindableTargetHit | undefined): void {
  if (!hit) {
    ctx.setBindingHighlight(undefined);
    return;
  }
  ctx.setBindingHighlight({
    elementId: hit.element.id,
    point: hit.point,
    mode: hit.binding.mode
  });
}

function clearFeedback(ctx: EditorContext): void {
  ctx.setPreviewElements([]);
  ctx.setBindingHighlight(undefined);
  ctx.setSnapGuides([]);
}

function cancelPlacing(runtime: LinearToolRuntime, ctx: EditorContext): void {
  runtime.placing = null;
  ctx.setPlacingLinear?.(false);
  clearFeedback(ctx);
}

function dedupeWorldPoints(points: readonly Point[]): Point[] {
  if (points.length === 0) return [];
  const deduped: Point[] = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    if (distanceBetween(deduped[deduped.length - 1], points[i]) > DISTINCT_POINT_EPSILON) {
      deduped.push(points[i]);
    }
  }
  return deduped;
}

function buildLinearElement(options: {
  def: ElementDefinition;
  id: string;
  seed: number;
  worldPoints: readonly Point[];
  supportsBinding: boolean;
  startBinding?: ElementBinding;
  endBinding?: ElementBinding;
  ctx: EditorContext;
  round: boolean;
}): WhiteboardElement {
  const { def, id, seed, worldPoints, supportsBinding, startBinding, endBinding, ctx, round } =
    options;
  const origin = worldPoints[0];
  const relPoints: PointTuple[] = worldPoints.map(pt => [pt.x - origin.x, pt.y - origin.y]);
  const style = ctx.getCurrentStyle();
  const extraStyle = ctx.getExtraStyle?.();
  const pathType = extraStyle?.pathType ?? 'curved';

  const rawElement = def.createDefault({
    id,
    x: origin.x,
    y: origin.y,
    points: relPoints,
    seed,
    style,
    pathType,
    ...(supportsBinding && extraStyle !== undefined
      ? { startHead: extraStyle.startHead, endHead: extraStyle.endHead }
      : {}),
    ...(supportsBinding && startBinding !== undefined ? { startBinding } : {}),
    ...(supportsBinding && endBinding !== undefined ? { endBinding } : {})
  });

  const element =
    supportsBinding && rawElement.type === 'arrow'
      ? ({
          ...rawElement,
          ...(startBinding !== undefined ? { startBinding } : {}),
          ...(endBinding !== undefined ? { endBinding } : {})
        } as ArrowElement)
      : rawElement;

  return round ? roundElementCoords(element) : element;
}

function resolveTargetPoint(options: {
  anchor: Point;
  event: ScenePointerEvent;
  ctx: EditorContext;
  lookup: ElementRegistry;
  snapTargets: SnapTarget[];
  tolerance: number;
  supportsBinding: boolean;
  showFeedback: boolean;
}): ResolvedPoint {
  const { anchor, event, ctx, lookup, snapTargets, tolerance, supportsBinding, showFeedback } =
    options;
  const angleSnapped = event.modifiers.shift
    ? snapPointTo15Degrees(anchor, event.point)
    : event.point;

  const endHit =
    supportsBinding && !event.modifiers.shift && !isPrimaryModifier(event.modifiers)
      ? pickBindableTarget(ctx.getElements(), lookup, angleSnapped, tolerance)
      : undefined;

  let snappedPoint: Point = endHit ? endHit.point : angleSnapped;
  if (!endHit && !event.modifiers.shift && !isPrimaryModifier(event.modifiers)) {
    const snap = snapMove(
      { x: snappedPoint.x, y: snappedPoint.y, width: 0, height: 0 },
      ctx.getElements(),
      undefined,
      {
        zoom: ctx.getViewport().zoom,
        disabled: false,
        targets: snapTargets
      }
    );
    snappedPoint = { x: snappedPoint.x + snap.dx, y: snappedPoint.y + snap.dy };
    if (showFeedback) {
      ctx.setSnapGuides(snap.guides);
    }
  } else if (showFeedback) {
    ctx.setSnapGuides([]);
  }

  if (showFeedback) {
    setBindingHighlightFromHit(ctx, supportsBinding ? endHit : undefined);
  }

  return {
    point: snappedPoint,
    snappedNonBoundPoint: endHit ? angleSnapped : snappedPoint,
    endHit
  };
}

function updatePlacingPreview(runtime: LinearToolRuntime, ctx: EditorContext): void {
  const placing = runtime.placing;
  if (!placing) return;
  const def = resolveElementDef(ctx, runtime.elementType, runtime.fallbackElements);
  if (!def) return;

  const lookup = createContextElementLookup(ctx, runtime.fallbackElements);
  const snapTargets = createSnapTargetsForContext(ctx, runtime.fallbackElements);
  const tolerance = DEFAULT_BINDING_TOLERANCE_PX / ctx.getViewport().zoom;
  const lastPlaced = placing.points[placing.points.length - 1];
  const lastScreen = ctx.sceneToScreen(lastPlaced.checkPoint);
  const nearLast =
    distanceBetween(placing.lastPointerEvent.screenPoint, lastScreen) <= CLICK_SLOP_PX;

  if (nearLast) {
    ctx.setSnapGuides([]);
    const checkBinding =
      runtime.supportsBinding &&
      lastPlaced.allowEndBinding &&
      !isPrimaryModifier(placing.lastPointerEvent.modifiers);
    const endHit = checkBinding
      ? pickBindableTarget(ctx.getElements(), lookup, lastPlaced.point, tolerance)
      : undefined;
    setBindingHighlightFromHit(ctx, endHit);

    const previewPoints: Point[] =
      placing.points.length === 1
        ? [placing.points[0].point, placing.points[0].point]
        : [
            ...placing.points.slice(0, -1).map(p => p.point),
            endHit ? endHit.point : lastPlaced.point
          ];
    const preview = buildLinearElement({
      def,
      id: placing.id,
      seed: placing.seed,
      worldPoints: previewPoints,
      supportsBinding: runtime.supportsBinding,
      startBinding: placing.startBinding,
      endBinding: placing.points.length >= 2 ? endHit?.binding : undefined,
      ctx,
      round: false
    });
    ctx.setPreviewElements([preview]);
    return;
  }

  const resolved = resolveTargetPoint({
    anchor: lastPlaced.point,
    event: placing.lastPointerEvent,
    ctx,
    lookup,
    snapTargets,
    tolerance,
    supportsBinding: runtime.supportsBinding,
    showFeedback: true
  });

  const preview = buildLinearElement({
    def,
    id: placing.id,
    seed: placing.seed,
    worldPoints: [...placing.points.map(p => p.point), resolved.point],
    supportsBinding: runtime.supportsBinding,
    startBinding: placing.startBinding,
    endBinding: resolved.endHit?.binding,
    ctx,
    round: false
  });
  ctx.setPreviewElements([preview]);
}

function finishPlacing(
  runtime: LinearToolRuntime,
  ctx: EditorContext,
  options: { switchToSelect: boolean; allowEndBinding?: boolean }
): void {
  const session = runtime.placing;
  if (!session) return;
  runtime.placing = null;
  ctx.setPlacingLinear?.(false);
  clearFeedback(ctx);

  const worldPoints = session.points.map(p => p.point);
  let endBinding: ElementBinding | undefined;
  const lastPlaced = session.points[session.points.length - 1];
  const allowEnd = options.allowEndBinding ?? true;
  if (
    runtime.supportsBinding &&
    worldPoints.length >= 2 &&
    lastPlaced.allowEndBinding &&
    allowEnd
  ) {
    const lookup = createContextElementLookup(ctx, runtime.fallbackElements);
    const tolerance = DEFAULT_BINDING_TOLERANCE_PX / ctx.getViewport().zoom;
    const endHit = pickBindableTarget(ctx.getElements(), lookup, lastPlaced.point, tolerance);
    if (endHit) {
      endBinding = endHit.binding;
      worldPoints[worldPoints.length - 1] = endHit.point;
    }
  }

  const distinctPoints = dedupeWorldPoints(worldPoints);
  if (distinctPoints.length < 2) {
    return;
  }

  const def = resolveElementDef(ctx, runtime.elementType, runtime.fallbackElements);
  if (!def) return;

  const element = buildLinearElement({
    def,
    id: session.id,
    seed: session.seed,
    worldPoints: distinctPoints,
    supportsBinding: runtime.supportsBinding,
    startBinding: session.startBinding,
    endBinding,
    ctx,
    round: true
  });

  ctx.commit(
    scene => ({ ...scene, elements: [...scene.elements, element] }),
    `Create ${runtime.elementType}`
  );
  ctx.setSelection([element.id]);
  if (options.switchToSelect && !ctx.isToolLocked()) {
    ctx.setActiveTool('select');
  }
}

function createPlacingStepGesture(
  runtime: LinearToolRuntime,
  downEvent: ScenePointerEvent,
  ctx: EditorContext
): Gesture {
  const activePlacing = runtime.placing!;
  const lookup = createContextElementLookup(ctx, runtime.fallbackElements);
  const snapTargets = createSnapTargetsForContext(ctx, runtime.fallbackElements);
  const tolerance = DEFAULT_BINDING_TOLERANCE_PX / ctx.getViewport().zoom;
  const lastPlaced = activePlacing.points[activePlacing.points.length - 1];
  const anchor = lastPlaced.point;
  let dragged = false;
  let latestEvent = downEvent;

  return {
    move(moveEvent) {
      latestEvent = moveEvent;
      activePlacing.lastPointerEvent = moveEvent;
      if (
        !dragged &&
        distanceBetween(downEvent.screenPoint, moveEvent.screenPoint) > CLICK_SLOP_PX
      ) {
        dragged = true;
      }
      updatePlacingPreview(runtime, ctx);
    },
    modifiersChanged(modifiers) {
      latestEvent = { ...latestEvent, modifiers };
      activePlacing.lastPointerEvent = latestEvent;
      updatePlacingPreview(runtime, ctx);
    },
    up(upEvent) {
      activePlacing.lastPointerEvent = upEvent;
      const didDrag =
        dragged || distanceBetween(downEvent.screenPoint, upEvent.screenPoint) > CLICK_SLOP_PX;

      if (!didDrag) {
        const lastScreen = ctx.sceneToScreen(lastPlaced.checkPoint);
        if (distanceBetween(upEvent.screenPoint, lastScreen) <= CLICK_SLOP_PX) {
          finishPlacing(runtime, ctx, {
            switchToSelect: true,
            allowEndBinding: !isPrimaryModifier(upEvent.modifiers)
          });
          return;
        }
      }

      const resolved = resolveTargetPoint({
        anchor,
        event: upEvent,
        ctx,
        lookup,
        snapTargets,
        tolerance,
        supportsBinding: runtime.supportsBinding,
        showFeedback: false
      });

      activePlacing.points.push({
        point: resolved.snappedNonBoundPoint,
        checkPoint: upEvent.point,
        allowEndBinding: !isPrimaryModifier(upEvent.modifiers) && !upEvent.modifiers.shift
      });
      updatePlacingPreview(runtime, ctx);
    },
    cancel() {
      cancelPlacing(runtime, ctx);
    }
  };
}

function createInitialGesture(
  runtime: LinearToolRuntime,
  downEvent: ScenePointerEvent,
  ctx: EditorContext,
  def: ElementDefinition
): Gesture {
  const lookup = createContextElementLookup(ctx, runtime.fallbackElements);
  const snapTargets = createSnapTargetsForContext(ctx, runtime.fallbackElements);
  const tolerance = DEFAULT_BINDING_TOLERANCE_PX / ctx.getViewport().zoom;
  const id = ctx.nextId();
  const seed = ctx.nextSeed();

  const startHit =
    runtime.supportsBinding && !isPrimaryModifier(downEvent.modifiers)
      ? pickBindableTarget(ctx.getElements(), lookup, downEvent.point, tolerance)
      : undefined;
  const startPoint: Point = startHit ? startHit.point : downEvent.point;
  const startBinding: ElementBinding | undefined = startHit?.binding;

  let latestEvent = downEvent;
  let dragged = false;

  const buildTwoPoint = (
    event: ScenePointerEvent,
    round: boolean,
    showFeedback: boolean
  ): { element: WhiteboardElement; length: number } => {
    const resolved = resolveTargetPoint({
      anchor: startPoint,
      event,
      ctx,
      lookup,
      snapTargets,
      tolerance,
      supportsBinding: runtime.supportsBinding,
      showFeedback
    });
    const element = buildLinearElement({
      def,
      id,
      seed,
      worldPoints: [startPoint, resolved.point],
      supportsBinding: runtime.supportsBinding,
      startBinding,
      endBinding: resolved.endHit?.binding,
      ctx,
      round
    });
    return {
      element,
      length: distanceBetween(startPoint, resolved.point)
    };
  };

  if (startHit) {
    setBindingHighlightFromHit(ctx, startHit);
  }

  return {
    move(moveEvent) {
      latestEvent = moveEvent;
      if (!dragged) {
        if (distanceBetween(downEvent.screenPoint, moveEvent.screenPoint) <= CLICK_SLOP_PX) {
          return;
        }
        dragged = true;
      }
      const { element } = buildTwoPoint(moveEvent, false, true);
      ctx.setPreviewElements([element]);
    },
    modifiersChanged(modifiers) {
      latestEvent = { ...latestEvent, modifiers };
      if (!dragged) return;
      const { element } = buildTwoPoint(latestEvent, false, true);
      ctx.setPreviewElements([element]);
    },
    up(upEvent) {
      const didDrag =
        dragged || distanceBetween(downEvent.screenPoint, upEvent.screenPoint) > CLICK_SLOP_PX;

      if (didDrag) {
        clearFeedback(ctx);
        const { element, length } = buildTwoPoint(upEvent, true, false);
        if (length < runtime.minDragSize) {
          return;
        }
        ctx.commit(
          scene => ({ ...scene, elements: [...scene.elements, element] }),
          `Create ${runtime.elementType}`
        );
        ctx.setSelection([element.id]);
        if (!ctx.isToolLocked()) {
          ctx.setActiveTool('select');
        }
        return;
      }

      runtime.placing = {
        id,
        seed,
        points: [
          {
            point: startPoint,
            checkPoint: downEvent.point,
            allowEndBinding: !isPrimaryModifier(downEvent.modifiers) && !downEvent.modifiers.shift
          }
        ],
        startBinding,
        lastPointerEvent: upEvent
      };
      ctx.setPlacingLinear?.(true);
      updatePlacingPreview(runtime, ctx);
    },
    cancel() {
      cancelPlacing(runtime, ctx);
    }
  };
}

function handleLinearKeyDown(
  runtime: LinearToolRuntime,
  key: KeyInput,
  ctx: EditorContext
): boolean {
  const placing = runtime.placing;
  if (!placing) return false;

  if (key.key === 'Escape') {
    cancelPlacing(runtime, ctx);
    return true;
  }

  if (key.key === 'Enter' && !key.modifiers.ctrl && !key.modifiers.meta && !key.modifiers.alt) {
    finishPlacing(runtime, ctx, { switchToSelect: true });
    return true;
  }

  const isDeleteKey =
    (key.key === 'Backspace' || key.key === 'Delete') &&
    !key.modifiers.ctrl &&
    !key.modifiers.meta &&
    !key.modifiers.alt &&
    !key.modifiers.shift;
  const isUndoKey =
    isPrimaryModifier(key.modifiers) &&
    !key.modifiers.shift &&
    !key.modifiers.alt &&
    (key.key.toLowerCase() === 'z' || key.code === 'KeyZ');

  if (isDeleteKey || isUndoKey) {
    if (placing.points.length <= 1) {
      cancelPlacing(runtime, ctx);
    } else {
      placing.points.pop();
      updatePlacingPreview(runtime, ctx);
    }
    return true;
  }

  return false;
}

/**
 * Tool factory for linear elements (`line` and `arrow`).
 * Supports press-and-drag two-point creation as well as click-by-click multi-point placement
 * (double-click, click near last point, Enter, or switching tool finishes; Esc cancels;
 * Backspace/Delete/Ctrl+Z removes the last placed point).
 */
export function createLinearTool(config: LinearToolConfig): ToolDefinition {
  // State lives on `runtime` per tool instance (created per board via `createBuiltInTools`).
  const runtime: LinearToolRuntime = {
    elementType: config.elementType,
    fallbackElements: config.elements ?? elementRegistry,
    minDragSize: config.minDragSize ?? DEFAULT_MIN_DRAG_SIZE,
    supportsBinding: config.elementType === 'arrow',
    placing: null,
    lastHoverEvent: undefined
  };

  return {
    id: config.id,
    label: config.label,
    shortcuts: config.shortcuts,
    sticky: false,
    allowInViewMode: false,

    getCursor(_event, ctx) {
      return ctx.mode === 'view' ? 'default' : 'crosshair';
    },

    onPointerMove(event: ScenePointerEvent, ctx: EditorContext) {
      runtime.lastHoverEvent = event;
      if (ctx.mode === 'view') {
        if (runtime.placing) {
          cancelPlacing(runtime, ctx);
        } else {
          ctx.setBindingHighlight(undefined);
        }
        return;
      }

      if (runtime.placing) {
        runtime.placing.lastPointerEvent = event;
        updatePlacingPreview(runtime, ctx);
        return;
      }

      if (!runtime.supportsBinding || isPrimaryModifier(event.modifiers)) {
        ctx.setBindingHighlight(undefined);
        return;
      }
      const lookup = createContextElementLookup(ctx, runtime.fallbackElements);
      const tolerance = DEFAULT_BINDING_TOLERANCE_PX / ctx.getViewport().zoom;
      const hit = pickBindableTarget(ctx.getElements(), lookup, event.point, tolerance);
      setBindingHighlightFromHit(ctx, hit);
    },

    onModifiersChanged(modifiers: Modifiers, ctx: EditorContext) {
      if (ctx.mode === 'view') return;
      if (runtime.placing) {
        runtime.placing.lastPointerEvent = { ...runtime.placing.lastPointerEvent, modifiers };
        updatePlacingPreview(runtime, ctx);
        return;
      }
      if (!runtime.supportsBinding) return;
      if (isPrimaryModifier(modifiers)) {
        ctx.setBindingHighlight(undefined);
        return;
      }
      if (runtime.lastHoverEvent) {
        const lookup = createContextElementLookup(ctx, runtime.fallbackElements);
        const tolerance = DEFAULT_BINDING_TOLERANCE_PX / ctx.getViewport().zoom;
        const hit = pickBindableTarget(
          ctx.getElements(),
          lookup,
          runtime.lastHoverEvent.point,
          tolerance
        );
        setBindingHighlightFromHit(ctx, hit);
      }
    },

    onPointerDown(downEvent: ScenePointerEvent, ctx: EditorContext): Gesture | null {
      if (ctx.mode === 'view' || downEvent.button !== 'primary') return null;

      const def = resolveElementDef(ctx, runtime.elementType, runtime.fallbackElements);
      if (!def) return null;

      if (runtime.placing) {
        return createPlacingStepGesture(runtime, downEvent, ctx);
      }
      return createInitialGesture(runtime, downEvent, ctx, def);
    },

    onKeyDown(key: KeyInput, ctx: EditorContext): boolean {
      return handleLinearKeyDown(runtime, key, ctx);
    },

    onDeactivate(ctx) {
      runtime.lastHoverEvent = undefined;
      if (runtime.placing) {
        if (ctx.mode === 'view') {
          cancelPlacing(runtime, ctx);
        } else {
          finishPlacing(runtime, ctx, { switchToSelect: false });
        }
        return;
      }
      clearFeedback(ctx);
    },

    onCancel(ctx) {
      const wasPlacing = runtime.placing !== null;
      runtime.lastHoverEvent = undefined;
      cancelPlacing(runtime, ctx);
      return wasPlacing;
    }
  };
}
