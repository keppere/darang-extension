import type { EditorContext, ScenePointerEvent } from '@ext/whiteboard/renderer/core/editorContext';
import { panViewport } from '@ext/whiteboard/renderer/core/viewport';
import type { Gesture, ToolDefinition } from './types';

/** Start a screen-space pan gesture reusable by both the Hand tool and Space/middle-drag panning. */
export function startPanGesture(event: ScenePointerEvent, ctx: EditorContext): Gesture | null {
  if (!ctx.allowNavigation) return null;
  const startScreen = event.screenPoint;
  const startViewport = ctx.getViewport();

  return {
    move(moveEvent) {
      const dx = moveEvent.screenPoint.x - startScreen.x;
      const dy = moveEvent.screenPoint.y - startScreen.y;
      ctx.setViewport(panViewport(startViewport, dx, dy));
    },
    modifiersChanged() {},
    up() {},
    cancel() {
      ctx.setViewport(startViewport);
    }
  };
}

/** Create the Hand tool for panning the viewport in edit or view mode. */
export function createHandTool(): ToolDefinition {
  return {
    id: 'hand',
    label: 'Hand',
    shortcuts: ['h'],
    sticky: true,
    allowInViewMode: true,

    getCursor(_event, ctx) {
      return ctx.allowNavigation ? 'grab' : 'default';
    },

    onPointerDown(event, ctx) {
      if (event.button !== 'primary') return null;
      return startPanGesture(event, ctx);
    }
  };
}
