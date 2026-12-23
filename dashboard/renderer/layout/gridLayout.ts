export const GRID_COLUMNS = 12;
export const MIN_WIDGET_W = 2;
export const MIN_WIDGET_H = 2;

export interface LayoutBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function clampInt(val: number, min: number, max: number = Number.MAX_SAFE_INTEGER): number {
  if (Number.isNaN(val)) return min;
  if (!Number.isFinite(val)) {
    return val > 0 ? max : min;
  }
  const rounded = Math.round(val);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded === 0 ? 0 : rounded;
}

/** Integers; w in [MIN_WIDGET_W, GRID_COLUMNS]; h >= MIN_WIDGET_H; x in [0, GRID_COLUMNS - w]; y >= 0. NaN/Infinity -> the nearest valid value. */
export function clampBox(box: LayoutBox): LayoutBox {
  const w = clampInt(box.w, MIN_WIDGET_W, GRID_COLUMNS);
  const h = clampInt(box.h, MIN_WIDGET_H);
  const x = clampInt(box.x, 0, GRID_COLUMNS - w);
  const y = clampInt(box.y, 0);
  return {
    id: box.id,
    x,
    y,
    w,
    h
  };
}

/** True when two boxes share at least one grid cell. Touching edges do not overlap. */
export function overlaps(a: LayoutBox, b: LayoutBox): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Put `moved` (clamped) where it asks to be and push every other box that it overlaps DOWN, cascading, until
 *  nothing overlaps. Returns every box, same order as `boxes`, `moved` replaced by its clamped version. */
export function resolveCollisions(boxes: LayoutBox[], moved: LayoutBox): LayoutBox[] {
  const clampedMoved = clampBox(moved);
  const movedIndex = boxes.findIndex(b => b.id === moved.id);

  interface IndexedBox extends LayoutBox {
    originalIndex: number;
  }

  const otherBoxes: IndexedBox[] = [];
  for (let i = 0; i < boxes.length; i++) {
    if (i !== movedIndex) {
      // Clamped too: a hand-edited file may hold a box outside the grid.
      otherBoxes.push({ ...clampBox(boxes[i]), originalIndex: i });
    }
  }

  // Process the other boxes ordered by (y, x, original index)
  otherBoxes.sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    if (a.x !== b.x) return a.x - b.x;
    return a.originalIndex - b.originalIndex;
  });

  const placed: LayoutBox[] = [clampedMoved];
  const resolvedByIndex = new Map<number, LayoutBox>();

  for (const box of otherBoxes) {
    let currentY = box.y;

    while (true) {
      const testBox: LayoutBox = {
        id: box.id,
        x: box.x,
        y: currentY,
        w: box.w,
        h: box.h
      };

      let maxBottom = currentY;
      let hasCollision = false;

      for (const p of placed) {
        if (overlaps(testBox, p)) {
          hasCollision = true;
          const bottom = p.y + p.h;
          if (bottom > maxBottom) {
            maxBottom = bottom;
          }
        }
      }

      if (!hasCollision) {
        break;
      }

      currentY = maxBottom;
    }

    const finalBox: LayoutBox = {
      id: box.id,
      x: box.x,
      y: currentY,
      w: box.w,
      h: box.h
    };

    placed.push(finalBox);
    resolvedByIndex.set(box.originalIndex, finalBox);
  }

  const result: LayoutBox[] = [];
  for (let i = 0; i < boxes.length; i++) {
    if (i === movedIndex) {
      result.push(clampedMoved);
    } else {
      result.push(resolvedByIndex.get(i)!);
    }
  }

  // Unknown moved.id (not in boxes): the box is added to the result at the end (clamped)
  if (movedIndex === -1) {
    result.push(clampedMoved);
  }

  return result;
}

/**
 * Normalise a layout through `resolveCollisions`, keeping the same order and non-layout fields.
 * Before collision resolution, every box's y is capped at total layout height so hostile
 * files with enormous y coordinates cannot create unbounded canvases.
 * A layout that is already valid comes out unchanged.
 */
export function normalizeLayout<T extends LayoutBox>(boxes: T[]): T[] {
  if (boxes.length === 0) return boxes;

  const totalH = boxes.reduce((sum, b) => {
    const h = Number.isFinite(b.h) ? Math.max(MIN_WIDGET_H, Math.round(b.h)) : MIN_WIDGET_H;
    return sum + h;
  }, 0);

  const cappedBoxes = boxes.map(b => ({
    ...b,
    y: typeof b.y === 'number' && Number.isFinite(b.y) ? Math.min(b.y, totalH) : b.y
  }));

  const resolved = resolveCollisions(cappedBoxes, cappedBoxes[0]);
  return boxes.map((b, i) => ({
    ...b,
    x: resolved[i].x,
    y: resolved[i].y,
    w: resolved[i].w,
    h: resolved[i].h
  }));
}

/** Keyboard step: move by whole cells, clamped to the grid. */
export function moveBy(box: LayoutBox, dx: number, dy: number): LayoutBox {
  const stepX = Number.isFinite(dx) ? Math.round(dx) : 0;
  const stepY = Number.isFinite(dy) ? Math.round(dy) : 0;
  return clampBox({
    ...box,
    x: box.x + stepX,
    y: box.y + stepY
  });
}

/** Keyboard step: resize by whole cells, clamped to MIN sizes and the right edge. */
export function resizeBy(box: LayoutBox, dw: number, dh: number): LayoutBox {
  const clamped = clampBox(box);
  const stepW = Number.isFinite(dw) ? Math.round(dw) : 0;
  const stepH = Number.isFinite(dh) ? Math.round(dh) : 0;
  const maxW = GRID_COLUMNS - clamped.x;
  const w = clampInt(clamped.w + stepW, MIN_WIDGET_W, maxW);
  const h = clampInt(clamped.h + stepH, MIN_WIDGET_H);
  return {
    id: clamped.id,
    x: clamped.x,
    y: clamped.y,
    w,
    h
  };
}

/** The boxes of `after` whose x, y, w or h differ from the box with the same id in `before`. */
export function changedBoxes(before: LayoutBox[], after: LayoutBox[]): LayoutBox[] {
  const beforeById = new Map<string, LayoutBox>(before.map(b => [b.id, b]));
  return after.filter(a => {
    const b = beforeById.get(a.id);
    if (!b) return true;
    return b.x !== a.x || b.y !== a.y || b.w !== a.w || b.h !== a.h;
  });
}
