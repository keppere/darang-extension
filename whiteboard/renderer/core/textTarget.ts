import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import type { EditorContext } from './editorContext';
import { toLocalPoint, type Bounds, type Point } from './geometry';
import { getElementBounds, isBaseElement } from './sceneHelpers';

function isInside(inner: Bounds, outer: Bounds): boolean {
  const isWithin =
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;
  return isWithin && (inner.width < outer.width || inner.height < outer.height);
}

/**
 * The element whose text a click at `point` writes: what lies on top there, where the inside of a shape without a fill
 * counts as the shape. Through such a shape one still reaches a text, a line, and a shape that lies wholly inside it.
 */
export function findTextTarget(
  ctx: EditorContext,
  point: Point,
  tolerance: number,
  fallbackElements: ElementRegistry = elementRegistry
): WhiteboardElement | undefined {
  const elements = ctx.getElements();
  let unfilled: { element: WhiteboardElement; bounds: Bounds } | undefined;

  for (const el of [...elements].reverse()) {
    const def = ctx.getElementDefinition?.(el.type) ?? fallbackElements.get(el.type);
    if (!def || !isBaseElement(el)) continue;
    const isHit = def.hitTest(el, point, tolerance);
    const outline = def.capabilities.labelable ? def.outline?.(el) : undefined;
    const bounds = getElementBounds(el, def);

    if (isHit) {
      if (unfilled && outline && !isInside(bounds, unfilled.bounds)) return unfilled.element;
      const containerId = 'containerId' in el ? el.containerId : undefined;
      return elements.find(item => item.id === containerId) ?? el;
    }
    if (!outline || (unfilled && !isInside(bounds, unfilled.bounds))) continue;
    const box: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
    if (isPointInsideOutline(toLocalPoint(point, box, el.angle), outline)) {
      unfilled = { element: el, bounds };
    }
  }
  return unfilled?.element;
}

function isPointInsideOutline(
  local: Point,
  outline: ReturnType<NonNullable<ElementDefinition['outline']>>
): boolean {
  switch (outline.kind) {
    case 'roundedRect':
      return (
        local.x >= outline.x &&
        local.x <= outline.x + outline.width &&
        local.y >= outline.y &&
        local.y <= outline.y + outline.height
      );
    case 'ellipse':
      if (outline.rx <= 0 || outline.ry <= 0) return false;
      return (
        ((local.x - outline.cx) / outline.rx) ** 2 + ((local.y - outline.cy) / outline.ry) ** 2 <= 1
      );
    case 'polygon': {
      const pts = outline.points;
      if (pts.length < 3) return false;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
        const xi = pts[i].x;
        const yi = pts[i].y;
        const xj = pts[j].x;
        const yj = pts[j].y;
        const intersects =
          yi > local.y !== yj > local.y && local.x < ((xj - xi) * (local.y - yi)) / (yj - yi) + xi;
        if (intersects) inside = !inside;
      }
      return inside;
    }
    default: {
      const exhaustive: never = outline;
      throw new Error(`Unsupported outline kind: ${String(exhaustive)}`);
    }
  }
}
