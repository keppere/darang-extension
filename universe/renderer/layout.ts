/** Where things go so that they do not lie over each other: the names on the sky, and the tooltip among the panels. */

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const overlaps = (a: Rect, b: Rect): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export interface Label {
  text: string;
  /** The left end of the text's baseline, px. */
  x: number;
  y: number;
  width: number;
  /** The size of the body it names. */
  size: number;
  alpha: number;
}

/** The height of a name above and below its baseline (an 11 px font), px. */
const LABEL_ASCENT = 10;
const LABEL_DESCENT = 3;

/** The names that can be drawn without lying over one another: where two would, the bigger body's stays. */
export function labelsThatFit(labels: Label[]): Label[] {
  const taken: Rect[] = [];
  return [...labels]
    .sort((a, b) => b.size - a.size)
    .filter(l => {
      const box: Rect = {
        left: l.x,
        top: l.y - LABEL_ASCENT,
        right: l.x + l.width,
        bottom: l.y + LABEL_DESCENT
      };
      if (taken.some(other => overlaps(box, other))) return false;
      taken.push(box);
      return true;
    });
}

/** The gap between the pointer and a tooltip, and between a tooltip and the edge, px. */
const POINTER_GAP = 14;
const EDGE_GAP = 8;

/**
 * Where a tooltip of this size opens for a pointer: below and to the right of it, or on another side of it when that would
 * leave `bounds` or lie over one of `obstacles`. When no side is free it stays inside `bounds`, above the obstacles.
 */
export function placeTooltip(
  pointer: { x: number; y: number },
  size: { width: number; height: number },
  bounds: Rect,
  obstacles: Rect[]
): { left: number; top: number } {
  const { width, height } = size;
  const right = pointer.x + POINTER_GAP;
  const left = pointer.x - POINTER_GAP - width;
  const below = pointer.y + POINTER_GAP;
  const above = pointer.y - POINTER_GAP - height;
  const rectAt = (at: { left: number; top: number }): Rect => ({
    ...at,
    right: at.left + width,
    bottom: at.top + height
  });
  const free = [
    { left: right, top: below },
    { left: right, top: above },
    { left, top: below },
    { left, top: above }
  ].find(at => {
    const r = rectAt(at);
    return (
      r.left >= bounds.left + EDGE_GAP &&
      r.top >= bounds.top + EDGE_GAP &&
      r.right <= bounds.right - EDGE_GAP &&
      r.bottom <= bounds.bottom - EDGE_GAP &&
      !obstacles.some(o => overlaps(r, o))
    );
  });
  if (free) return free;
  const at = {
    left: Math.max(bounds.left + EDGE_GAP, Math.min(right, bounds.right - EDGE_GAP - width)),
    top: Math.max(bounds.top + EDGE_GAP, Math.min(below, bounds.bottom - EDGE_GAP - height))
  };
  const inTheWay = obstacles.filter(o => overlaps(rectAt(at), o)).map(o => o.top);
  if (inTheWay.length === 0) return at;
  return {
    left: at.left,
    top: Math.max(bounds.top + EDGE_GAP, Math.min(...inTheWay) - EDGE_GAP - height)
  };
}
