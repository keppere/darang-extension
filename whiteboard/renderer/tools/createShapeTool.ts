import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import {
  isPrimaryModifier,
  type EditorContext,
  type ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';
import { normalizeBounds, roundCoord, type Bounds } from '@ext/whiteboard/renderer/core/geometry';
import { roundElementCoords } from '@ext/whiteboard/renderer/core/sceneHelpers';
import { snapResize } from '@ext/whiteboard/renderer/core/snapping';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { BoxHandle } from '@ext/whiteboard/renderer/elements/types';
import { createSnapTargetsForContext, resolveElementDef } from './helpers';
import type { Gesture, ToolDefinition } from './types';

export interface DragCreateToolConfig {
  readonly id: string;
  readonly label: string;
  readonly shortcuts: readonly string[];
  readonly elementType: string;
  readonly elements?: ElementRegistry;
  readonly minDragSize?: number;
}

const DEFAULT_MIN_DRAG_SIZE = 2;

function computeCreateBounds(
  origin: { x: number; y: number },
  current: { x: number; y: number },
  square: boolean
): Bounds {
  const dx = current.x - origin.x;
  const dy = current.y - origin.y;
  if (square) {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    return {
      x: dx < 0 ? origin.x - size : origin.x,
      y: dy < 0 ? origin.y - size : origin.y,
      width: size,
      height: size
    };
  }
  return normalizeBounds(origin.x, origin.y, current.x, current.y);
}

function getCreateDragHandle(
  origin: { x: number; y: number },
  current: { x: number; y: number }
): BoxHandle {
  const v = current.y < origin.y ? 'n' : 's';
  const h = current.x < origin.x ? 'w' : 'e';
  return `${v}${h}`;
}

/**
 * Generic drag-to-create tool factory backed by `ElementDefinition.createDefault`.
 * Supports Shift (equal width/height), snapping guides (disabled with Ctrl/Cmd), and tool lock (`Q`).
 */
export function createDragCreateTool(config: DragCreateToolConfig): ToolDefinition {
  const fallbackElements = config.elements ?? elementRegistry;
  const minDragSize = config.minDragSize ?? DEFAULT_MIN_DRAG_SIZE;

  return {
    id: config.id,
    label: config.label,
    shortcuts: config.shortcuts,
    sticky: false,
    allowInViewMode: false,

    getCursor(_event, ctx) {
      return ctx.mode === 'view' ? 'default' : 'crosshair';
    },

    onPointerDown(downEvent: ScenePointerEvent, ctx: EditorContext): Gesture | null {
      if (ctx.mode === 'view' || downEvent.button !== 'primary') return null;

      const def = resolveElementDef(ctx, config.elementType, fallbackElements);
      if (!def) return null;

      const id = ctx.nextId();
      const seed = ctx.nextSeed();
      const style = ctx.getCurrentStyle();
      const snapTargets = createSnapTargetsForContext(ctx, fallbackElements);
      let latestEvent = downEvent;
      let hasMoved = false;

      const buildShape = (
        event: ScenePointerEvent,
        round: boolean,
        showGuides: boolean
      ): { bounds: Bounds; element: WhiteboardElement } => {
        const rawBounds = computeCreateBounds(downEvent.point, event.point, event.modifiers.shift);
        let bounds = rawBounds;

        if (hasMoved && (rawBounds.width > 0 || rawBounds.height > 0)) {
          const snap = snapResize(rawBounds, ctx.getElements(), undefined, {
            zoom: ctx.getViewport().zoom,
            handle: getCreateDragHandle(downEvent.point, event.point),
            preserveAspect: event.modifiers.shift,
            disabled: isPrimaryModifier(event.modifiers),
            minSize: 0,
            targets: snapTargets
          });
          bounds = snap.bounds;
          if (showGuides) {
            ctx.setSnapGuides(snap.guides);
          }
        } else if (showGuides) {
          ctx.setSnapGuides([]);
        }

        const element = def.createDefault({
          id,
          x: round ? roundCoord(bounds.x) : bounds.x,
          y: round ? roundCoord(bounds.y) : bounds.y,
          width: round ? roundCoord(bounds.width) : bounds.width,
          height: round ? roundCoord(bounds.height) : bounds.height,
          seed,
          style
        });
        return {
          bounds,
          element: round ? roundElementCoords(element) : element
        };
      };

      return {
        move(moveEvent) {
          latestEvent = moveEvent;
          hasMoved = true;
          ctx.setPreviewElements([buildShape(moveEvent, false, true).element]);
        },
        modifiersChanged(modifiers) {
          if (!hasMoved) return;
          latestEvent = { ...latestEvent, modifiers };
          ctx.setPreviewElements([buildShape(latestEvent, false, true).element]);
        },
        up(upEvent) {
          ctx.setPreviewElements([]);
          ctx.setSnapGuides([]);
          const { bounds, element } = buildShape(upEvent, true, false);
          if (bounds.width < minDragSize && bounds.height < minDragSize) {
            return;
          }
          ctx.commit(
            scene => ({ ...scene, elements: [...scene.elements, element] }),
            `Create ${config.elementType}`
          );
          ctx.setSelection([element.id]);
          if (!ctx.isToolLocked()) {
            ctx.setActiveTool('select');
          }
        },
        cancel() {
          ctx.setPreviewElements([]);
          ctx.setSnapGuides([]);
        }
      };
    },

    onDeactivate(ctx) {
      ctx.setPreviewElements([]);
      ctx.setSnapGuides([]);
    }
  };
}
