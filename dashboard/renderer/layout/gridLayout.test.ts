import { describe, it, expect } from 'vitest';
import {
  GRID_COLUMNS,
  MIN_WIDGET_W,
  MIN_WIDGET_H,
  type LayoutBox,
  clampBox,
  overlaps,
  resolveCollisions,
  moveBy,
  resizeBy,
  changedBoxes,
  normalizeLayout
} from './gridLayout';

describe('gridLayout', () => {
  describe('clampBox', () => {
    it('clamps negative coordinates and sizes to valid minimums', () => {
      const box: LayoutBox = { id: 'a', x: -5, y: -10, w: -2, h: -4 };
      const clamped = clampBox(box);
      expect(clamped).toEqual({
        id: 'a',
        x: 0,
        y: 0,
        w: MIN_WIDGET_W,
        h: MIN_WIDGET_H
      });
    });

    it('rounds fractional coordinates and dimensions to integers', () => {
      const box: LayoutBox = { id: 'b', x: 2.3, y: 3.7, w: 4.2, h: 3.8 };
      const clamped = clampBox(box);
      expect(clamped).toEqual({
        id: 'b',
        x: 2,
        y: 4,
        w: 4,
        h: 4
      });
    });

    it('replaces NaN with the nearest valid minimum values', () => {
      const box: LayoutBox = { id: 'c', x: NaN, y: NaN, w: NaN, h: NaN };
      const clamped = clampBox(box);
      expect(clamped).toEqual({
        id: 'c',
        x: 0,
        y: 0,
        w: MIN_WIDGET_W,
        h: MIN_WIDGET_H
      });
    });

    it('replaces Infinity and -Infinity with nearest valid values', () => {
      const posInf: LayoutBox = { id: 'inf1', x: Infinity, y: Infinity, w: Infinity, h: Infinity };
      const clampedPos = clampBox(posInf);
      expect(clampedPos.w).toBe(GRID_COLUMNS);
      expect(clampedPos.x).toBe(0); // 12 - 12 = 0
      expect(clampedPos.y).toBe(Number.MAX_SAFE_INTEGER);
      expect(clampedPos.h).toBe(Number.MAX_SAFE_INTEGER);

      const negInf: LayoutBox = {
        id: 'inf2',
        x: -Infinity,
        y: -Infinity,
        w: -Infinity,
        h: -Infinity
      };
      const clampedNeg = clampBox(negInf);
      expect(clampedNeg).toEqual({
        id: 'inf2',
        x: 0,
        y: 0,
        w: MIN_WIDGET_W,
        h: MIN_WIDGET_H
      });
    });

    it('clamps boxes that are too wide to GRID_COLUMNS', () => {
      const box: LayoutBox = { id: 'd', x: 0, y: 0, w: 20, h: 3 };
      const clamped = clampBox(box);
      expect(clamped.w).toBe(GRID_COLUMNS);
      expect(clamped.x).toBe(0);
    });

    it('clamps x when x + w extends beyond GRID_COLUMNS', () => {
      const box: LayoutBox = { id: 'e', x: 8, y: 2, w: 6, h: 2 };
      const clamped = clampBox(box);
      // w = 6 fits, so max x is 12 - 6 = 6
      expect(clamped).toEqual({
        id: 'e',
        x: 6,
        y: 2,
        w: 6,
        h: 2
      });
      expect(clamped.x + clamped.w).toBe(12);
    });

    it('leaves already valid boxes untouched', () => {
      const box: LayoutBox = { id: 'f', x: 4, y: 5, w: 4, h: 3 };
      expect(clampBox(box)).toEqual(box);
    });
  });

  describe('overlaps', () => {
    it('returns true when boxes share grid cells', () => {
      const a: LayoutBox = { id: 'a', x: 0, y: 0, w: 4, h: 4 };
      const b: LayoutBox = { id: 'b', x: 2, y: 2, w: 4, h: 4 };
      expect(overlaps(a, b)).toBe(true);
      expect(overlaps(b, a)).toBe(true);
    });

    it('returns false when touching edges horizontally', () => {
      const a: LayoutBox = { id: 'a', x: 0, y: 0, w: 4, h: 4 };
      const b: LayoutBox = { id: 'b', x: 4, y: 0, w: 4, h: 4 };
      expect(overlaps(a, b)).toBe(false);
      expect(overlaps(b, a)).toBe(false);
    });

    it('returns false when touching edges vertically', () => {
      const a: LayoutBox = { id: 'a', x: 0, y: 0, w: 4, h: 4 };
      const b: LayoutBox = { id: 'b', x: 0, y: 4, w: 4, h: 4 };
      expect(overlaps(a, b)).toBe(false);
      expect(overlaps(b, a)).toBe(false);
    });

    it('returns false when touching only at a corner', () => {
      const a: LayoutBox = { id: 'a', x: 0, y: 0, w: 4, h: 4 };
      const b: LayoutBox = { id: 'b', x: 4, y: 4, w: 4, h: 4 };
      expect(overlaps(a, b)).toBe(false);
      expect(overlaps(b, a)).toBe(false);
    });

    it('returns false when boxes are completely separated', () => {
      const a: LayoutBox = { id: 'a', x: 0, y: 0, w: 2, h: 2 };
      const b: LayoutBox = { id: 'b', x: 6, y: 6, w: 2, h: 2 };
      expect(overlaps(a, b)).toBe(false);
    });

    it('returns true when one box contains another', () => {
      const outer: LayoutBox = { id: 'o', x: 0, y: 0, w: 6, h: 6 };
      const inner: LayoutBox = { id: 'i', x: 1, y: 1, w: 2, h: 2 };
      expect(overlaps(outer, inner)).toBe(true);
      expect(overlaps(inner, outer)).toBe(true);
    });
  });

  describe('resolveCollisions', () => {
    it('no collision leaves every box untouched', () => {
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 6, y: 0, w: 4, h: 2 },
        { id: 'c', x: 0, y: 3, w: 4, h: 2 }
      ];
      const moved: LayoutBox = { id: 'b', x: 6, y: 1, w: 4, h: 2 };

      const result = resolveCollisions(boxes, moved);
      expect(result).toEqual([
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 6, y: 1, w: 4, h: 2 },
        { id: 'c', x: 0, y: 3, w: 4, h: 2 }
      ]);
    });

    it('handles a single push directly downward', () => {
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 3 },
        { id: 'b', x: 0, y: 4, w: 4, h: 3 }
      ];
      // Move a to overlap b: a asks to be at y=3 (covering y 3..6)
      const moved: LayoutBox = { id: 'a', x: 0, y: 3, w: 4, h: 3 };

      const result = resolveCollisions(boxes, moved);
      expect(result).toEqual([
        { id: 'a', x: 0, y: 3, w: 4, h: 3 },
        { id: 'b', x: 0, y: 6, w: 4, h: 3 }
      ]);
    });

    it('handles a cascade of three stacked boxes', () => {
      const boxes: LayoutBox[] = [
        { id: 'm', x: 0, y: 10, w: 4, h: 3 },
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 0, y: 2, w: 4, h: 2 },
        { id: 'c', x: 0, y: 4, w: 4, h: 2 }
      ];
      // Drop m at y=0 (covering 0..3)
      const moved: LayoutBox = { id: 'm', x: 0, y: 0, w: 4, h: 3 };

      const result = resolveCollisions(boxes, moved);
      expect(result).toEqual([
        { id: 'm', x: 0, y: 0, w: 4, h: 3 },
        { id: 'a', x: 0, y: 3, w: 4, h: 2 },
        { id: 'b', x: 0, y: 5, w: 4, h: 2 },
        { id: 'c', x: 0, y: 7, w: 4, h: 2 }
      ]);
      // Verify no overlaps in result
      for (let i = 0; i < result.length; i++) {
        for (let j = i + 1; j < result.length; j++) {
          expect(overlaps(result[i], result[j])).toBe(false);
        }
      }
    });

    it('handles a push that lands next to another column without moving it', () => {
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 4, y: 2, w: 4, h: 3 }
      ];
      // Move m into column 0 at y=0..2
      const moved: LayoutBox = { id: 'm', x: 0, y: 0, w: 4, h: 2 };
      const allBoxes = [boxes[0], boxes[1]];

      const result = resolveCollisions(allBoxes, moved);
      // 'a' is pushed down to y=2. Box 'b' is at x=4, y=2.
      // Since they are in different columns, 'b' must not move!
      expect(result).toEqual([
        { id: 'a', x: 0, y: 2, w: 4, h: 2 },
        { id: 'b', x: 4, y: 2, w: 4, h: 3 },
        { id: 'm', x: 0, y: 0, w: 4, h: 2 }
      ]);
      expect(overlaps(result[0], result[1])).toBe(false);
    });

    it('handles a moved box dropped on two boxes at once', () => {
      const boxes: LayoutBox[] = [
        { id: 'left', x: 0, y: 0, w: 4, h: 3 },
        { id: 'right', x: 4, y: 0, w: 4, h: 2 },
        { id: 'wide', x: 0, y: 10, w: 8, h: 2 }
      ];
      // Drop 'wide' across both columns at y=0
      const moved: LayoutBox = { id: 'wide', x: 0, y: 0, w: 8, h: 2 };

      const result = resolveCollisions(boxes, moved);
      expect(result).toEqual([
        { id: 'left', x: 0, y: 2, w: 4, h: 3 },
        { id: 'right', x: 4, y: 2, w: 4, h: 2 },
        { id: 'wide', x: 0, y: 0, w: 8, h: 2 }
      ]);
      expect(overlaps(result[0], result[1])).toBe(false);
      expect(overlaps(result[0], result[2])).toBe(false);
      expect(overlaps(result[1], result[2])).toBe(false);
    });

    it('handles a moved box that grows over a box below it', () => {
      const boxes: LayoutBox[] = [
        { id: 'top', x: 0, y: 0, w: 4, h: 2 },
        { id: 'bottom', x: 0, y: 2, w: 4, h: 2 }
      ];
      // Resize 'top' to h=4 (covering 0..4)
      const moved: LayoutBox = { id: 'top', x: 0, y: 0, w: 4, h: 4 };

      const result = resolveCollisions(boxes, moved);
      expect(result).toEqual([
        { id: 'top', x: 0, y: 0, w: 4, h: 4 },
        { id: 'bottom', x: 0, y: 4, w: 4, h: 2 }
      ]);
    });

    it('does not mutate input boxes or moved box', () => {
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 0, y: 1, w: 4, h: 2 }
      ];
      const moved: LayoutBox = { id: 'a', x: 0, y: 0, w: 4, h: 3 };

      const boxesCopy = JSON.parse(JSON.stringify(boxes));
      const movedCopy = JSON.parse(JSON.stringify(moved));

      resolveCollisions(boxes, moved);

      expect(boxes).toEqual(boxesCopy);
      expect(moved).toEqual(movedCopy);
    });

    it('returns identical output for identical input (deterministic)', () => {
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 0, y: 1, w: 4, h: 2 },
        { id: 'c', x: 2, y: 0, w: 4, h: 4 }
      ];
      const moved: LayoutBox = { id: 'm', x: 0, y: 0, w: 6, h: 3 };

      const res1 = resolveCollisions(boxes, moved);
      const res2 = resolveCollisions(boxes, moved);
      expect(res1).toEqual(res2);
    });

    it('appends unknown moved.id to the end (clamped), resolving others around it', () => {
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 0, y: 2, w: 4, h: 2 }
      ];
      const moved: LayoutBox = { id: 'unknown', x: 0, y: 0, w: 4, h: 3 };

      const result = resolveCollisions(boxes, moved);
      expect(result).toEqual([
        { id: 'a', x: 0, y: 3, w: 4, h: 2 },
        { id: 'b', x: 0, y: 5, w: 4, h: 2 },
        { id: 'unknown', x: 0, y: 0, w: 4, h: 3 }
      ]);
    });

    it('resolves legacy pre-existing overlaps in input boxes', () => {
      // Input has overlaps between a and b that do not involve m
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 4 },
        { id: 'b', x: 0, y: 2, w: 4, h: 4 },
        { id: 'm', x: 6, y: 0, w: 4, h: 2 }
      ];
      const moved: LayoutBox = { id: 'm', x: 6, y: 0, w: 4, h: 2 };

      const result = resolveCollisions(boxes, moved);
      expect(result).toEqual([
        { id: 'a', x: 0, y: 0, w: 4, h: 4 },
        { id: 'b', x: 0, y: 4, w: 4, h: 4 },
        { id: 'm', x: 6, y: 0, w: 4, h: 2 }
      ]);
      expect(overlaps(result[0], result[1])).toBe(false);
    });
  });

  describe('seeded property test (200 random layouts of 1-15 boxes)', () => {
    function mulberry32(seed: number) {
      return function () {
        let t = (seed += 0x6d2b79f5);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    it('maintains grid invariants and resolves all collisions across 200 random layouts', () => {
      const rand = mulberry32(42);

      for (let iter = 0; iter < 200; iter++) {
        const numBoxes = Math.floor(rand() * 15) + 1; // 1 to 15 boxes
        const boxes: LayoutBox[] = [];

        for (let i = 0; i < numBoxes; i++) {
          const w = Math.floor(rand() * (GRID_COLUMNS - MIN_WIDGET_W + 1)) + MIN_WIDGET_W;
          const h = Math.floor(rand() * 4) + MIN_WIDGET_H;
          const x = Math.floor(rand() * (GRID_COLUMNS - w + 1));
          const y = Math.floor(rand() * 20);
          boxes.push({ id: `box-${iter}-${i}`, x, y, w, h });
        }

        // Pick moved: 80% existing, 20% new
        let moved: LayoutBox;
        if (rand() < 0.8) {
          const target = boxes[Math.floor(rand() * boxes.length)];
          const w = Math.floor(rand() * 8) + 2;
          const h = Math.floor(rand() * 4) + 2;
          const x = Math.floor(rand() * (GRID_COLUMNS - w + 1));
          const y = Math.floor(rand() * 15);
          moved = { id: target.id, x, y, w, h };
        } else {
          moved = {
            id: `new-${iter}`,
            x: Math.floor(rand() * 8),
            y: Math.floor(rand() * 10),
            w: 4,
            h: 3
          };
        }

        const result = resolveCollisions(boxes, moved);

        // 1. Result never overlaps
        for (let a = 0; a < result.length; a++) {
          for (let b = a + 1; b < result.length; b++) {
            const hasOverlap = overlaps(result[a], result[b]);
            if (hasOverlap) {
              throw new Error(
                `Overlap detected between box ${result[a].id} (${JSON.stringify(result[a])}) and box ${result[b].id} (${JSON.stringify(result[b])}) at iteration ${iter}`
              );
            }
          }
        }

        // 2. Every box is inside the grid and coordinates are integers
        for (const b of result) {
          expect(Number.isInteger(b.x)).toBe(true);
          expect(Number.isInteger(b.y)).toBe(true);
          expect(Number.isInteger(b.w)).toBe(true);
          expect(Number.isInteger(b.h)).toBe(true);

          expect(b.w).toBeGreaterThanOrEqual(MIN_WIDGET_W);
          expect(b.w).toBeLessThanOrEqual(GRID_COLUMNS);
          expect(b.h).toBeGreaterThanOrEqual(MIN_WIDGET_H);
          expect(b.x).toBeGreaterThanOrEqual(0);
          expect(b.x + b.w).toBeLessThanOrEqual(GRID_COLUMNS);
          expect(b.y).toBeGreaterThanOrEqual(0);
        }

        // 3. x/w/h of non-moved boxes unchanged
        // 4. y never decreases
        for (const b of result) {
          if (b.id !== moved.id) {
            const orig = boxes.find(o => o.id === b.id)!;
            expect(b.x).toBe(orig.x);
            expect(b.w).toBe(orig.w);
            expect(b.h).toBe(orig.h);
            expect(b.y).toBeGreaterThanOrEqual(orig.y);
          }
        }
      }
    });
  });

  describe('moveBy and resizeBy', () => {
    describe('moveBy', () => {
      const box: LayoutBox = { id: 'm', x: 4, y: 4, w: 4, h: 3 };

      it('moves by whole cells within boundaries', () => {
        expect(moveBy(box, 2, 3)).toEqual({ id: 'm', x: 6, y: 7, w: 4, h: 3 });
        expect(moveBy(box, -2, -2)).toEqual({ id: 'm', x: 2, y: 2, w: 4, h: 3 });
      });

      it('clamps at left edge (x >= 0)', () => {
        expect(moveBy(box, -10, 0)).toEqual({ id: 'm', x: 0, y: 4, w: 4, h: 3 });
      });

      it('clamps at top edge (y >= 0)', () => {
        expect(moveBy(box, 0, -10)).toEqual({ id: 'm', x: 4, y: 0, w: 4, h: 3 });
      });

      it('clamps at right edge (x + w <= GRID_COLUMNS)', () => {
        // w is 4, max x is 12 - 4 = 8
        expect(moveBy(box, 10, 0)).toEqual({ id: 'm', x: 8, y: 4, w: 4, h: 3 });
      });
    });

    describe('resizeBy', () => {
      const box: LayoutBox = { id: 'r', x: 4, y: 4, w: 4, h: 3 };

      it('resizes by whole cells', () => {
        expect(resizeBy(box, 2, 2)).toEqual({ id: 'r', x: 4, y: 4, w: 6, h: 5 });
      });

      it('never moves x when expanding to the right edge', () => {
        // x=4, w can expand up to 12 - 4 = 8
        const resized = resizeBy(box, 10, 0);
        expect(resized.x).toBe(4);
        expect(resized.w).toBe(8);
        expect(resized.x + resized.w).toBe(12);
      });

      it('clamps to MIN_WIDGET_W and MIN_WIDGET_H when shrinking', () => {
        const resized = resizeBy(box, -10, -10);
        expect(resized.x).toBe(4);
        expect(resized.w).toBe(MIN_WIDGET_W);
        expect(resized.h).toBe(MIN_WIDGET_H);
      });
    });
  });

  describe('changedBoxes', () => {
    it('returns empty array when before and after are identical', () => {
      const boxes: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 4, y: 0, w: 4, h: 2 }
      ];
      expect(changedBoxes(boxes, boxes)).toEqual([]);
    });

    it('returns boxes whose coordinates or dimensions changed', () => {
      const before: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', x: 4, y: 0, w: 4, h: 2 },
        { id: 'c', x: 0, y: 3, w: 4, h: 2 }
      ];
      const after: LayoutBox[] = [
        { id: 'a', x: 0, y: 1, w: 4, h: 2 }, // changed y
        { id: 'b', x: 4, y: 0, w: 4, h: 2 }, // unchanged
        { id: 'c', x: 0, y: 3, w: 6, h: 2 } // changed w
      ];

      expect(changedBoxes(before, after)).toEqual([after[0], after[2]]);
    });

    it('includes boxes in after that were not present in before', () => {
      const before: LayoutBox[] = [{ id: 'a', x: 0, y: 0, w: 4, h: 2 }];
      const after: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 2 },
        { id: 'new', x: 4, y: 0, w: 4, h: 2 }
      ];
      expect(changedBoxes(before, after)).toEqual([after[1]]);
    });
  });

  describe('100-box timing sanity check', () => {
    it('resolves collisions for 100 boxes in well under 50 ms', () => {
      const boxes: LayoutBox[] = [];
      // Create 100 boxes in rows of 2 (w=6, h=2)
      for (let i = 0; i < 100; i++) {
        const col = i % 2;
        const row = Math.floor(i / 2);
        boxes.push({
          id: `box-${i}`,
          x: col * 6,
          y: row * 2,
          w: 6,
          h: 2
        });
      }

      // Drop a tall moved box at x=0, y=0 (w=6, h=10) that pushes 50 boxes down
      const moved: LayoutBox = { id: 'moved-box', x: 0, y: 0, w: 6, h: 10 };

      const start = performance.now();
      const result = resolveCollisions(boxes, moved);
      const elapsed = performance.now() - start;

      expect(elapsed).toBeLessThan(50);
      expect(result.length).toBe(101);

      // Verify no overlaps in the resulting 100+ boxes
      for (let a = 0; a < result.length; a++) {
        for (let b = a + 1; b < result.length; b++) {
          expect(overlaps(result[a], result[b])).toBe(false);
        }
      }
    });
  });

  describe('normalizeLayout', () => {
    it('returns empty array unchanged when boxes is empty', () => {
      expect(normalizeLayout([])).toEqual([]);
    });

    it('normalizes a hostile layout into non-overlapping in-grid boxes', () => {
      const hostile: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 4, h: 3 },
        { id: 'b', x: 0, y: 0, w: 4, h: 3 },
        { id: 'c', x: 10, y: 0, w: 6, h: 2 },
        { id: 'd', x: -2, y: 1, w: 0, h: 0 },
        { id: 'e', x: 2.4, y: 1.7, w: 4.2, h: 3.8 },
        { id: 'f', x: 0, y: 1000000, w: 4, h: 2 }
      ];

      const result = normalizeLayout(hostile);
      expect(result).toHaveLength(6);

      for (const b of result) {
        expect(Number.isInteger(b.x)).toBe(true);
        expect(Number.isInteger(b.y)).toBe(true);
        expect(Number.isInteger(b.w)).toBe(true);
        expect(Number.isInteger(b.h)).toBe(true);
        expect(b.w).toBeGreaterThanOrEqual(MIN_WIDGET_W);
        expect(b.w).toBeLessThanOrEqual(GRID_COLUMNS);
        expect(b.h).toBeGreaterThanOrEqual(MIN_WIDGET_H);
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.w).toBeLessThanOrEqual(GRID_COLUMNS);
        expect(b.y).toBeGreaterThanOrEqual(0);
      }

      for (let i = 0; i < result.length; i++) {
        for (let j = i + 1; j < result.length; j++) {
          expect(overlaps(result[i], result[j])).toBe(false);
        }
      }
    });

    it('leaves an already valid layout unchanged and in the same order', () => {
      const valid: LayoutBox[] = [
        { id: 'a', x: 0, y: 0, w: 6, h: 3 },
        { id: 'b', x: 6, y: 0, w: 6, h: 3 },
        { id: 'c', x: 0, y: 3, w: 12, h: 4 }
      ];

      const result = normalizeLayout(valid);
      expect(result).toEqual(valid);
    });

    it('caps an enormous y to at most totalH, while leaving valid layouts with smaller gaps unchanged', () => {
      // 1. Box with huge y: totalH = 2 + 2 = 4, so huge y ends at most totalH
      const boxesWithHugeY: LayoutBox[] = [
        { id: 'b1', x: 0, y: 0, w: 4, h: 2 },
        { id: 'b2', x: 0, y: 1000000, w: 4, h: 2 }
      ];
      const totalH = 4;
      const resultHugeY = normalizeLayout(boxesWithHugeY);
      expect(resultHugeY[1].y).toBeLessThanOrEqual(totalH);

      // 2. Valid layout with a gap smaller than totalH
      const validWithGap: LayoutBox[] = [
        { id: 'g1', x: 0, y: 0, w: 4, h: 2 },
        { id: 'g2', x: 0, y: 3, w: 4, h: 2 }
      ];
      const resultGap = normalizeLayout(validWithGap);
      expect(resultGap).toEqual(validWithGap);
    });

    it('preserves additional properties on input boxes', () => {
      interface CustomBox extends LayoutBox {
        title: string;
        customFlag: boolean;
      }
      const boxes: CustomBox[] = [
        { id: 'a', title: 'Box A', customFlag: true, x: 0, y: 0, w: 4, h: 2 },
        { id: 'b', title: 'Box B', customFlag: false, x: 0, y: 0, w: 4, h: 2 }
      ];

      const result = normalizeLayout(boxes);
      expect(result[0].title).toBe('Box A');
      expect(result[0].customFlag).toBe(true);
      expect(result[1].title).toBe('Box B');
      expect(result[1].customFlag).toBe(false);
      expect(overlaps(result[0], result[1])).toBe(false);
    });
  });
});
