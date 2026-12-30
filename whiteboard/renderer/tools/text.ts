import type { EditorContext, ScenePointerEvent } from '@ext/whiteboard/renderer/core/editorContext';
import { distanceBetween, normalizeBounds } from '@ext/whiteboard/renderer/core/geometry';
import {
  beginStandaloneTextEdit,
  beginTextEditForElement
} from '@ext/whiteboard/renderer/core/textEditing';
import { findTextTarget } from '@ext/whiteboard/renderer/core/textTarget';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { resolveElementDef } from './helpers';
import type { Gesture, ToolDefinition } from './types';

export interface TextToolOptions {
  readonly elements?: ElementRegistry;
  readonly dragThresholdPx?: number;
}

const DEFAULT_TEXT_DRAG_THRESHOLD_PX = 6;
const TEXT_HIT_TOLERANCE_PX = 6;

/**
 * Create the Text tool (`T`):
 * - click empty canvas -> auto-width text
 * - drag on canvas -> wrapped text
 * - click empty or labelled shape/arrow -> centred label
 * - click existing text -> edit it
 */
export function createTextTool(options: TextToolOptions = {}): ToolDefinition {
  const fallbackElements = options.elements ?? elementRegistry;
  const dragThresholdPx = options.dragThresholdPx ?? DEFAULT_TEXT_DRAG_THRESHOLD_PX;

  return {
    id: 'text',
    label: 'Text',
    shortcuts: ['t'],
    sticky: false,
    allowInViewMode: false,

    getCursor(_event, ctx) {
      return ctx.mode === 'view' ? 'default' : 'text';
    },

    onPointerDown(downEvent: ScenePointerEvent, ctx: EditorContext): Gesture | null {
      if (ctx.mode === 'view' || downEvent.button !== 'primary') return null;
      if (!resolveElementDef(ctx, 'text', fallbackElements)) return null;

      let isDragging = false;

      return {
        move(moveEvent) {
          const distScreen = distanceBetween(downEvent.screenPoint, moveEvent.screenPoint);
          if (!isDragging && distScreen < dragThresholdPx) return;
          isDragging = true;
          ctx.setMarquee(
            normalizeBounds(
              downEvent.point.x,
              downEvent.point.y,
              moveEvent.point.x,
              moveEvent.point.y
            )
          );
        },
        modifiersChanged() {},
        up(upEvent) {
          ctx.setMarquee(undefined);

          let started = false;
          const distScreen = distanceBetween(downEvent.screenPoint, upEvent.screenPoint);
          if (isDragging || distScreen >= dragThresholdPx) {
            const box = normalizeBounds(
              downEvent.point.x,
              downEvent.point.y,
              upEvent.point.x,
              upEvent.point.y
            );
            if (box.width >= 8) {
              started = beginStandaloneTextEdit(
                {
                  point: { x: box.x, y: box.y },
                  width: box.width,
                  height: box.height,
                  autoResize: false
                },
                ctx,
                fallbackElements
              );
            }
          }

          if (!started) {
            const tolerance = TEXT_HIT_TOLERANCE_PX / ctx.getViewport().zoom;
            const hit = findTextTarget(ctx, upEvent.point, tolerance, fallbackElements);
            if (hit) {
              started = beginTextEditForElement(hit, ctx, fallbackElements);
            }
            if (!started) {
              started = beginStandaloneTextEdit(
                { point: upEvent.point, autoResize: true },
                ctx,
                fallbackElements
              );
            }
          }

          if (started && !ctx.isToolLocked()) {
            ctx.setActiveTool('select');
          }
        },
        cancel() {
          ctx.setMarquee(undefined);
        }
      };
    },

    onDeactivate(ctx) {
      ctx.setMarquee(undefined);
    }
  };
}
