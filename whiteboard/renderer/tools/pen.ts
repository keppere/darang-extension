import type { DrawElement } from '@ext/whiteboard/shared/format';
import type { EditorContext, ScenePointerEvent } from '@ext/whiteboard/renderer/core/editorContext';
import { distanceBetween, type Point } from '@ext/whiteboard/renderer/core/geometry';
import { roundElementCoords } from '@ext/whiteboard/renderer/core/sceneHelpers';
import { simplifyDrawElement } from '@ext/whiteboard/renderer/elements/draw/simplify';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { normalizeWorldPoints } from '@ext/whiteboard/renderer/elements/shared/linear';
import { resolveElementDef } from './helpers';
import type { Gesture, ToolDefinition } from './types';

export interface PenToolOptions {
  readonly elements?: ElementRegistry;
  readonly minPointSpacing?: number;
  readonly simplifyTolerance?: number;
}

const DEFAULT_MIN_POINT_SPACING = 0.5;
const DEFAULT_SIMPLIFY_TOLERANCE = 0.5;

/**
 * Create the freehand Pen tool (`P`) producing simplified `draw` elements.
 */
export function createPenTool(options: PenToolOptions = {}): ToolDefinition {
  const fallbackElements = options.elements ?? elementRegistry;
  const minPointSpacing = options.minPointSpacing ?? DEFAULT_MIN_POINT_SPACING;
  const simplifyTolerance = options.simplifyTolerance ?? DEFAULT_SIMPLIFY_TOLERANCE;

  return {
    id: 'pen',
    label: 'Pen',
    shortcuts: ['p'],
    sticky: false,
    allowInViewMode: false,

    getCursor(_event, ctx) {
      return ctx.mode === 'view' ? 'default' : 'crosshair';
    },

    onPointerDown(downEvent: ScenePointerEvent, ctx: EditorContext): Gesture | null {
      if (ctx.mode === 'view' || downEvent.button !== 'primary') return null;

      const def = resolveElementDef(ctx, 'draw', fallbackElements);
      if (!def) return null;

      const id = ctx.nextId();
      const seed = ctx.nextSeed();
      const style = ctx.getCurrentStyle();
      const worldPoints: Point[] = [downEvent.point];

      const buildPreview = (): DrawElement => {
        const normalized = normalizeWorldPoints(worldPoints);
        return def.createDefault({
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
          const raw = buildPreview();
          const simplified = simplifyDrawElement(raw, simplifyTolerance);
          const committed = roundElementCoords(simplified);
          ctx.commit(
            scene => ({ ...scene, elements: [...scene.elements, committed] }),
            'Create draw'
          );
          ctx.setSelection([committed.id]);
          if (!ctx.isToolLocked()) {
            ctx.setActiveTool('select');
          }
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
