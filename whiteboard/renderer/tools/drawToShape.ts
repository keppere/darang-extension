import type {
  ArrowElement,
  DrawElement,
  LineElement,
  PointTuple,
  WhiteboardElement
} from '@ext/whiteboard/shared/format';
import { pickBindableTarget } from '@ext/whiteboard/renderer/core/binding';
import {
  isPrimaryModifier,
  type EditorContext,
  type ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';
import {
  boundsFromPoints,
  distanceBetween,
  type Point
} from '@ext/whiteboard/renderer/core/geometry';
import { roundElementCoords } from '@ext/whiteboard/renderer/core/sceneHelpers';
import {
  recognizeShape,
  type RecognizedShape
} from '@ext/whiteboard/renderer/core/shapeRecognition';
import { simplifyDrawElement } from '@ext/whiteboard/renderer/elements/draw/simplify';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { normalizeWorldPoints } from '@ext/whiteboard/renderer/elements/shared/linear';
import {
  DEFAULT_BINDING_TOLERANCE_PX,
  createContextElementLookup,
  resolveElementDef
} from './helpers';
import type { Gesture, ToolDefinition } from './types';

export interface DrawToShapeToolOptions {
  readonly elements?: ElementRegistry;
  readonly minPointSpacing?: number;
  readonly simplifyTolerance?: number;
  readonly minClickDragPx?: number;
}

const DEFAULT_MIN_POINT_SPACING = 0.5;
const DEFAULT_SIMPLIFY_TOLERANCE = 0.5;
const DEFAULT_MIN_CLICK_DRAG_PX = 2;

function computeStrokeLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += distanceBetween(points[i - 1], points[i]);
  }
  return total;
}

function buildCommittedElement(
  recognized: RecognizedShape,
  rawDraw: DrawElement,
  ctx: EditorContext,
  fallbackElements: ElementRegistry,
  allowArrowBinding: boolean,
  simplifyTolerance: number
): WhiteboardElement {
  const style = ctx.getCurrentStyle();
  const extraStyle = ctx.getExtraStyle?.();
  const id = rawDraw.id;
  const seed = rawDraw.seed;

  switch (recognized.kind) {
    case 'rectangle':
    case 'ellipse':
    case 'diamond':
    case 'triangle': {
      const def = resolveElementDef(ctx, recognized.kind, fallbackElements);
      if (!def) {
        return roundElementCoords(simplifyDrawElement(rawDraw, simplifyTolerance));
      }
      const base = def.createDefault({
        id,
        x: recognized.x,
        y: recognized.y,
        width: recognized.width,
        height: recognized.height,
        seed,
        style
      });
      return roundElementCoords({
        ...base,
        angle: recognized.angle === 0 ? 0 : recognized.angle
      });
    }

    case 'line': {
      const lineDef = resolveElementDef(ctx, 'line', fallbackElements);
      if (!lineDef) {
        return roundElementCoords(simplifyDrawElement(rawDraw, simplifyTolerance));
      }
      const origin = recognized.points[0];
      const relPoints: PointTuple[] = recognized.points.map(pt => [
        pt.x - origin.x,
        pt.y - origin.y
      ]);
      const created = lineDef.createDefault({
        id,
        x: origin.x,
        y: origin.y,
        points: relPoints,
        seed,
        style
      }) as LineElement;
      return roundElementCoords({
        ...created,
        pathType: recognized.pathType
      });
    }

    case 'arrow': {
      const arrowDef = resolveElementDef(ctx, 'arrow', fallbackElements);
      if (!arrowDef) {
        return roundElementCoords(simplifyDrawElement(rawDraw, simplifyTolerance));
      }
      const lookup = createContextElementLookup(ctx, fallbackElements);
      const zoom = ctx.getViewport().zoom;
      const tolerance = DEFAULT_BINDING_TOLERANCE_PX / (zoom > 0 ? zoom : 1);
      const rawStart = recognized.points[0];
      const rawEnd = recognized.points[recognized.points.length - 1];

      const startHit = allowArrowBinding
        ? pickBindableTarget(ctx.getElements(), lookup, rawStart, tolerance)
        : undefined;
      const endHit = allowArrowBinding
        ? pickBindableTarget(ctx.getElements(), lookup, rawEnd, tolerance)
        : undefined;

      const startPt = startHit ? startHit.point : rawStart;
      const endPt = endHit ? endHit.point : rawEnd;
      const relPoints: PointTuple[] = [
        [0, 0],
        [endPt.x - startPt.x, endPt.y - startPt.y]
      ];

      const created = arrowDef.createDefault({
        id,
        x: startPt.x,
        y: startPt.y,
        points: relPoints,
        seed,
        style,
        ...(extraStyle !== undefined
          ? { startHead: extraStyle.startHead, endHead: extraStyle.endHead }
          : {}),
        ...(startHit ? { startBinding: startHit.binding } : {}),
        ...(endHit ? { endBinding: endHit.binding } : {})
      }) as ArrowElement;

      return roundElementCoords({
        ...created,
        pathType: recognized.pathType
      });
    }

    case 'freehand':
      return roundElementCoords(simplifyDrawElement(rawDraw, simplifyTolerance));
  }
}

/**
 * Create the sticky "Draw to shape" tool (`S`).
 * Previews the raw freehand stroke while drawing and converts it on release to the
 * best-fitting shape (`rectangle`, `ellipse`, `diamond`, `triangle`, `line`, `arrow`),
 * or keeps it as a simplified `draw` stroke if confidence is too low.
 */
export function createDrawToShapeTool(options: DrawToShapeToolOptions = {}): ToolDefinition {
  const fallbackElements = options.elements ?? elementRegistry;
  const minPointSpacing = options.minPointSpacing ?? DEFAULT_MIN_POINT_SPACING;
  const simplifyTolerance = options.simplifyTolerance ?? DEFAULT_SIMPLIFY_TOLERANCE;
  const minClickDragPx = options.minClickDragPx ?? DEFAULT_MIN_CLICK_DRAG_PX;

  return {
    id: 'draw-to-shape',
    label: 'Draw to shape',
    shortcuts: ['s'],
    sticky: true,
    allowInViewMode: false,

    getCursor(_event, ctx) {
      return ctx.mode === 'view' ? 'default' : 'crosshair';
    },

    onPointerDown(downEvent: ScenePointerEvent, ctx: EditorContext): Gesture | null {
      if (ctx.mode === 'view' || downEvent.button !== 'primary') return null;

      const drawDef = resolveElementDef(ctx, 'draw', fallbackElements);
      if (!drawDef) return null;

      const id = ctx.nextId();
      const seed = ctx.nextSeed();
      const style = ctx.getCurrentStyle();
      const worldPoints: Point[] = [downEvent.point];

      const buildPreview = (): DrawElement => {
        const normalized = normalizeWorldPoints(worldPoints);
        return drawDef.createDefault({
          id,
          x: normalized.x,
          y: normalized.y,
          points: normalized.points,
          seed,
          style
        }) as DrawElement;
      };

      ctx.setPreviewElements([buildPreview()]);

      return {
        move(moveEvent) {
          const last = worldPoints[worldPoints.length - 1];
          if (distanceBetween(last, moveEvent.point) >= minPointSpacing) {
            worldPoints.push(moveEvent.point);
            ctx.setPreviewElements([buildPreview()]);
          }
        },
        modifiersChanged() {},
        up(upEvent) {
          ctx.setPreviewElements([]);
          const last = worldPoints[worldPoints.length - 1];
          if (distanceBetween(last, upEvent.point) >= minPointSpacing) {
            worldPoints.push(upEvent.point);
          }

          const zoom = ctx.getViewport().zoom;
          const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
          const strokeLen = computeStrokeLength(worldPoints);
          const bbox = boundsFromPoints(worldPoints);
          const diag = Math.hypot(bbox.width, bbox.height);
          if (
            worldPoints.length < 2 ||
            (strokeLen * safeZoom < minClickDragPx && diag * safeZoom < minClickDragPx)
          ) {
            return;
          }

          const rawDraw = buildPreview();
          const recognized = recognizeShape(worldPoints, safeZoom);
          const committed = buildCommittedElement(
            recognized,
            rawDraw,
            ctx,
            fallbackElements,
            !isPrimaryModifier(upEvent.modifiers),
            simplifyTolerance
          );

          ctx.commit(
            scene => ({ ...scene, elements: [...scene.elements, committed] }),
            `Create ${committed.type}`
          );
        },
        cancel() {
          ctx.setPreviewElements([]);
        }
      };
    },

    onDeactivate(ctx) {
      ctx.setPreviewElements([]);
    }
  };
}
