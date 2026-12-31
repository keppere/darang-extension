import type { ArrowElement, WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';
import type { Bounds, Point } from '@ext/whiteboard/renderer/core/geometry';
import {
  getElementBounds,
  isBaseElement,
  resolveSelectableElement
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import { buildSnapTargets, type SnapTarget } from '@ext/whiteboard/renderer/core/snapping';
import { getVisibleSceneBounds } from '@ext/whiteboard/renderer/core/viewport';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';

export const DEFAULT_BINDING_TOLERANCE_PX = 12;

/** Resolve an element definition from `ctx.getElementDefinition` or `fallbackElements`. */
export function resolveElementDef(
  ctx: EditorContext,
  type: string,
  fallbackElements: ElementRegistry
): ElementDefinition | undefined {
  return ctx.getElementDefinition?.(type) ?? fallbackElements.get(type);
}

/** Build an `ElementRegistry`-compatible view backed by `ctx` and `fallbackElements`. */
export function createContextElementLookup(
  ctx: EditorContext,
  fallbackElements: ElementRegistry
): ElementRegistry {
  return {
    register() {},
    get(type: string) {
      return resolveElementDef(ctx, type, fallbackElements);
    },
    require(type: string) {
      const def = resolveElementDef(ctx, type, fallbackElements);
      if (!def) {
        throw new Error(`Unknown element definition: ${type}`);
      }
      return def;
    },
    has(type: string) {
      return resolveElementDef(ctx, type, fallbackElements) !== undefined;
    },
    list() {
      return fallbackElements.list();
    },
    clear() {}
  };
}

/** Compute visible scene bounds when the mounted canvas has positive dimensions. */
export function getViewportSnapBounds(ctx: EditorContext): Bounds | undefined {
  const size = ctx.getCanvasSize();
  if (size.width <= 0 || size.height <= 0) return undefined;
  return getVisibleSceneBounds(ctx.getViewport(), size);
}

/** Precompute visible snap targets for a drag gesture. */
export function createSnapTargetsForContext(
  ctx: EditorContext,
  fallbackElements: ElementRegistry,
  excludeIds?: ReadonlySet<string> | readonly string[]
): SnapTarget[] {
  const lookup = createContextElementLookup(ctx, fallbackElements);
  return buildSnapTargets(ctx.getElements(), lookup, {
    excludeIds,
    viewportBounds: getViewportSnapBounds(ctx),
    getBounds: el => getElementBounds(el, resolveElementDef(ctx, el.type, fallbackElements))
  });
}

/** Find the topmost registered element hit at `point`, optionally resolving bound labels to their container. */
export function findTopmostHitElement(
  ctx: EditorContext,
  point: Point,
  fallbackElements: ElementRegistry,
  tolerancePx: number,
  options: { resolveLabels?: boolean } = {}
): WhiteboardElement | undefined {
  const resolveLabels = options.resolveLabels ?? true;
  const elements = ctx.getElements();
  const byId = new Map<string, WhiteboardElement>();
  for (const el of elements) {
    byId.set(el.id, el);
  }

  const tolerance = tolerancePx / ctx.getViewport().zoom;
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    const def = resolveElementDef(ctx, el.type, fallbackElements);
    if (!def || !isBaseElement(el)) continue;
    if (!def.hitTest(el, point, tolerance)) continue;

    if (!resolveLabels) {
      return el;
    }
    const target = resolveSelectableElement(el, byId);
    const targetDef = resolveElementDef(ctx, target.type, fallbackElements);
    if (targetDef && isBaseElement(target)) {
      return target;
    }
    return el;
  }
  return undefined;
}

/** Whether `el` is an arrow, whose ends can be bound to shapes. */
export function isArrowWithBindings(el: WhiteboardElement): el is ArrowElement {
  return el.type === 'arrow' && 'points' in el;
}
