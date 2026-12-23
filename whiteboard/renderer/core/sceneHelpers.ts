import type {
  ArrowElement,
  BaseElement,
  PointTuple,
  WhiteboardElement,
  WhiteboardScene
} from '@ext/whiteboard/shared/format';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { rotatedBounds, roundCoord, type Bounds } from './geometry';

/** Narrow a `WhiteboardElement` to `BaseElement` when all base geometry/style fields are present. */
export function isBaseElement(el: WhiteboardElement): el is BaseElement {
  return (
    typeof el.angle === 'number' &&
    typeof el.seed === 'number' &&
    Array.isArray(el.groupIds) &&
    typeof el.style === 'object' &&
    el.style !== null
  );
}

/** Return true when `el` is a bound label referencing a container element. */
export function isBoundLabelElement(
  el: WhiteboardElement
): el is WhiteboardElement & { containerId: string } {
  return 'containerId' in el && typeof el.containerId === 'string' && el.containerId.length > 0;
}

/** Resolve a hit bound-label element to its container element when present in `byId`. */
export function resolveSelectableElement(
  el: WhiteboardElement,
  byId: ReadonlyMap<string, WhiteboardElement>
): WhiteboardElement {
  if (isBoundLabelElement(el)) {
    return byId.get(el.containerId) ?? el;
  }
  return el;
}

function isPointTupleArray(value: unknown): value is PointTuple[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    item =>
      Array.isArray(item) &&
      item.length === 2 &&
      typeof item[0] === 'number' &&
      typeof item[1] === 'number'
  );
}

/** Compute scene-space bounds of `el`, falling back to rotated `el.{x,y,width,height}` for unknown types. */
export function getElementBounds(el: WhiteboardElement, def?: ElementDefinition): Bounds {
  if (def && isBaseElement(el)) {
    return def.bounds(el);
  }
  const raw: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
  const angle = typeof el.angle === 'number' && Number.isFinite(el.angle) ? el.angle : 0;
  return angle === 0 ? raw : rotatedBounds(raw, angle);
}

/** Return a copy of `el` translated by `(dx, dy)` in scene coordinates. */
export function translateElement(
  el: WhiteboardElement,
  dx: number,
  dy: number,
  round = false
): WhiteboardElement {
  const nextX = round ? roundCoord(el.x + dx) : el.x + dx;
  const nextY = round ? roundCoord(el.y + dy) : el.y + dy;
  return {
    ...el,
    x: nextX,
    y: nextY
  };
}

/** Round committed geometric coordinates (`x`, `y`, `width`, `height`, and relative `points`) to 2 decimals. */
export function roundElementCoords<E extends WhiteboardElement>(el: E): E {
  if ('points' in el && isPointTupleArray(el.points)) {
    return {
      ...el,
      x: roundCoord(el.x),
      y: roundCoord(el.y),
      width: roundCoord(el.width),
      height: roundCoord(el.height),
      points: el.points.map(([px, py]): PointTuple => [roundCoord(px), roundCoord(py)])
    };
  }

  return {
    ...el,
    x: roundCoord(el.x),
    y: roundCoord(el.y),
    width: roundCoord(el.width),
    height: roundCoord(el.height)
  };
}

/** Replace elements whose ids appear in `updates`, preserving layer order. */
export function replaceElementsInScene(
  scene: WhiteboardScene,
  updates: ReadonlyMap<string, WhiteboardElement>
): WhiteboardScene {
  if (updates.size === 0) return scene;
  return {
    ...scene,
    elements: scene.elements.map(el => updates.get(el.id) ?? el)
  };
}

/** Collect ids of elements whose `containerId` references any id in `containerIds`. */
export function collectBoundLabelElements(
  elements: readonly WhiteboardElement[],
  containerIds: ReadonlySet<string>
): WhiteboardElement[] {
  const labels: WhiteboardElement[] = [];
  for (const el of elements) {
    if (isBoundLabelElement(el) && containerIds.has(el.containerId)) {
      labels.push(el);
    }
  }
  return labels;
}

/** Drop arrow bindings pointing outside `movingIds` so a moved/nudged arrow detaches cleanly. */
export function unbindArrowIfTargetsNotMoved(
  el: WhiteboardElement,
  movingIds: ReadonlySet<string>
): WhiteboardElement {
  if (el.type !== 'arrow' || !('points' in el)) return el;
  const arrow = el as ArrowElement;
  const dropStart =
    arrow.startBinding !== undefined && !movingIds.has(arrow.startBinding.elementId);
  const dropEnd = arrow.endBinding !== undefined && !movingIds.has(arrow.endBinding.elementId);
  if (!dropStart && !dropEnd) return el;

  const next: ArrowElement = { ...arrow };
  if (dropStart) delete next.startBinding;
  if (dropEnd) delete next.endBinding;
  return next;
}
