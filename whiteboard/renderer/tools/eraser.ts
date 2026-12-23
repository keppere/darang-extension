import type { EditorContext, ScenePointerEvent } from '@ext/whiteboard/renderer/core/editorContext';
import { distanceBetween, lerpPoint, type Point } from '@ext/whiteboard/renderer/core/geometry';
import {
  collectBoundLabelElements,
  isBaseElement
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { findTopmostHitElement, resolveElementDef } from './helpers';
import type { Gesture, ToolDefinition } from './types';

export interface EraserToolOptions {
  readonly elements?: ElementRegistry;
  readonly hitTolerancePx?: number;
}

const DEFAULT_ERASER_TOLERANCE_PX = 6;
const MAX_SEGMENT_SAMPLES = 64;

/**
 * Create the sticky Eraser tool (`E`):
 * sweeps along the pointer path, highlights/collects hit elements, and deletes them
 * (along with any bound labels of erased containers) in one commit on pointerup.
 */
export function createEraserTool(options: EraserToolOptions = {}): ToolDefinition {
  const fallbackElements = options.elements ?? elementRegistry;
  const hitTolerancePx = options.hitTolerancePx ?? DEFAULT_ERASER_TOLERANCE_PX;

  const markHitAtPoint = (
    ctx: EditorContext,
    point: Point,
    erasedIds: Set<string>,
    tolerance: number
  ): void => {
    const elements = ctx.getElements();
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      const el = elements[i];
      if (erasedIds.has(el.id)) continue;
      const def = resolveElementDef(ctx, el.type, fallbackElements);
      if (!def || !isBaseElement(el)) continue;
      if (def.hitTest(el, point, tolerance)) {
        erasedIds.add(el.id);
        return;
      }
    }
  };

  const sweepSegment = (
    ctx: EditorContext,
    from: Point,
    to: Point,
    erasedIds: Set<string>,
    tolerance: number
  ): void => {
    const dist = distanceBetween(from, to);
    const step = Math.max(tolerance, 2);
    const steps = Math.min(MAX_SEGMENT_SAMPLES, Math.max(1, Math.ceil(dist / step)));
    for (let i = 1; i <= steps; i += 1) {
      markHitAtPoint(ctx, lerpPoint(from, to, i / steps), erasedIds, tolerance);
    }
  };

  return {
    id: 'eraser',
    label: 'Eraser',
    shortcuts: ['e'],
    sticky: true,
    allowInViewMode: false,

    getCursor(_event, ctx) {
      return ctx.mode === 'view' ? 'default' : 'crosshair';
    },

    onPointerMove(event: ScenePointerEvent, ctx: EditorContext) {
      if (ctx.mode === 'view') {
        ctx.setHoveredElementId(undefined);
        return;
      }
      const hit = findTopmostHitElement(ctx, event.point, fallbackElements, hitTolerancePx, {
        resolveLabels: false
      });
      ctx.setHoveredElementId(hit?.id);
    },

    onPointerDown(downEvent: ScenePointerEvent, ctx: EditorContext): Gesture | null {
      if (ctx.mode === 'view' || downEvent.button !== 'primary') return null;

      const erasedIds = new Set<string>();
      const tolerance = hitTolerancePx / ctx.getViewport().zoom;
      let prevPoint = downEvent.point;
      markHitAtPoint(ctx, downEvent.point, erasedIds, tolerance);

      return {
        move(moveEvent) {
          sweepSegment(ctx, prevPoint, moveEvent.point, erasedIds, tolerance);
          prevPoint = moveEvent.point;
          const hover = findTopmostHitElement(
            ctx,
            moveEvent.point,
            fallbackElements,
            hitTolerancePx,
            { resolveLabels: false }
          );
          ctx.setHoveredElementId(hover && !erasedIds.has(hover.id) ? hover.id : undefined);
        },
        modifiersChanged() {},
        up(upEvent) {
          sweepSegment(ctx, prevPoint, upEvent.point, erasedIds, tolerance);
          ctx.setHoveredElementId(undefined);
          if (erasedIds.size === 0) return;

          const toDelete = new Set(erasedIds);
          for (const label of collectBoundLabelElements(ctx.getElements(), erasedIds)) {
            toDelete.add(label.id);
          }

          ctx.commit(
            scene => ({
              ...scene,
              elements: scene.elements.filter(el => !toDelete.has(el.id))
            }),
            'Erase elements'
          );

          const remainingSelection = ctx.getSelection().filter(id => !toDelete.has(id));
          if (remainingSelection.length !== ctx.getSelection().length) {
            ctx.setSelection(remainingSelection);
          }
        },
        cancel() {
          erasedIds.clear();
          ctx.setHoveredElementId(undefined);
        }
      };
    },

    onDeactivate(ctx) {
      ctx.setHoveredElementId(undefined);
    }
  };
}
