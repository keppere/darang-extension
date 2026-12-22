import { describe, expect, it } from 'vitest';
import {
  addPoints,
  boundsCenter,
  boundsContainsBounds,
  boundsContainsPoint,
  boundsFromPoints,
  boundsIntersect,
  distanceBetween,
  distanceSquared,
  distanceToSegment,
  expandBounds,
  lerpPoint,
  midpoint,
  normalizeBounds,
  point,
  pointFromTuple,
  pointToTuple,
  rotatePoint,
  rotatedBounds,
  roundCoord,
  roundPoint,
  scalePoint,
  subtractPoints,
  toLocalPoint,
  toWorldPoint,
  translateBounds,
  unionBounds,
  unrotatePoint
} from './geometry';

describe('point helpers', () => {
  it('constructs, converts and transforms points', () => {
    const a = point(3, 4);
    const b = pointFromTuple([6, 8]);
    expect(pointToTuple(a)).toEqual([3, 4]);
    expect(addPoints(a, b)).toEqual({ x: 9, y: 12 });
    expect(subtractPoints(b, a)).toEqual({ x: 3, y: 4 });
    expect(scalePoint(a, 2)).toEqual({ x: 6, y: 8 });
    expect(midpoint(a, b)).toEqual({ x: 4.5, y: 6 });
    expect(lerpPoint(a, b, 0.25)).toEqual({ x: 3.75, y: 5 });
    expect(distanceSquared(a, b)).toBe(25);
    expect(distanceBetween(a, b)).toBe(5);
  });

  it('computes segment distance for interior, endpoint and degenerate segments', () => {
    const a = point(0, 0);
    const b = point(10, 0);
    expect(distanceToSegment(point(5, 3), a, b)).toBe(3);
    expect(distanceToSegment(point(-4, 3), a, b)).toBe(5);
    expect(distanceToSegment(point(14, 3), a, b)).toBe(5);
    expect(distanceToSegment(point(3, 4), a, a)).toBe(5);
  });

  it('rounds coordinates to 2 decimals without leaving -0', () => {
    expect(roundCoord(12.3456)).toBe(12.35);
    expect(Object.is(roundCoord(-0.001), 0)).toBe(true);
    expect(roundPoint({ x: 1.234, y: 5.678 })).toEqual({ x: 1.23, y: 5.68 });
  });
});

describe('rotation and local/world transforms', () => {
  it('rotates and unrotates points around a centre', () => {
    const center = point(100, 100);
    const p = point(120, 100);
    const quarterTurn = Math.PI / 2;

    const rotated = rotatePoint(p, center, quarterTurn);
    expect(rotated.x).toBeCloseTo(100, 8);
    expect(rotated.y).toBeCloseTo(120, 8);

    const restored = unrotatePoint(rotated, center, quarterTurn);
    expect(restored.x).toBeCloseTo(p.x, 8);
    expect(restored.y).toBeCloseTo(p.y, 8);

    expect(rotatePoint(p, center, 0)).toEqual(p);
  });

  it('converts cleanly between world and local element space with and without rotation', () => {
    const box = { x: 100, y: 50, width: 80, height: 40 };
    const worldCenter = boundsCenter(box);
    expect(worldCenter).toEqual({ x: 140, y: 70 });

    const localTopLeft = toLocalPoint({ x: 100, y: 50 }, box, 0);
    expect(localTopLeft).toEqual({ x: 0, y: 0 });
    expect(toWorldPoint(localTopLeft, box, 0)).toEqual({ x: 100, y: 50 });

    const angle = Math.PI / 3;
    const arbitraryLocal = point(15, 35);
    const world = toWorldPoint(arbitraryLocal, box, angle);
    const roundTripped = toLocalPoint(world, box, angle);
    expect(roundTripped.x).toBeCloseTo(arbitraryLocal.x, 8);
    expect(roundTripped.y).toBeCloseTo(arbitraryLocal.y, 8);
  });
});

describe('bounds helpers', () => {
  it('normalises, computes from points, unions, expands and translates bounds', () => {
    expect(normalizeBounds(50, 80, 10, 20)).toEqual({ x: 10, y: 20, width: 40, height: 60 });
    expect(boundsFromPoints([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(boundsFromPoints([point(10, 30), point(5, 40), point(25, 15)])).toEqual({
      x: 5,
      y: 15,
      width: 20,
      height: 25
    });

    expect(unionBounds([])).toBeUndefined();
    expect(
      unionBounds([
        { x: 0, y: 0, width: 10, height: 10 },
        { x: 20, y: 5, width: 15, height: 25 }
      ])
    ).toEqual({ x: 0, y: 0, width: 35, height: 30 });

    expect(expandBounds({ x: 10, y: 20, width: 30, height: 40 }, 5)).toEqual({
      x: 5,
      y: 15,
      width: 40,
      height: 50
    });
    expect(expandBounds({ x: 10, y: 20, width: 4, height: 4 }, -5)).toEqual({
      x: 15,
      y: 25,
      width: 0,
      height: 0
    });
    expect(translateBounds({ x: 10, y: 20, width: 30, height: 40 }, -3, 7)).toEqual({
      x: 7,
      y: 27,
      width: 30,
      height: 40
    });
  });

  it('tests containment, intersection and rotated bounds', () => {
    const outer = { x: 10, y: 10, width: 100, height: 50 };
    expect(boundsContainsPoint(outer, point(10, 10))).toBe(true);
    expect(boundsContainsPoint(outer, point(8, 10), 2)).toBe(true);
    expect(boundsContainsPoint(outer, point(7, 10), 2)).toBe(false);

    expect(boundsContainsBounds(outer, { x: 20, y: 20, width: 50, height: 30 })).toBe(true);
    expect(boundsContainsBounds(outer, { x: 20, y: 20, width: 95, height: 30 })).toBe(false);

    expect(boundsIntersect(outer, { x: 110, y: 60, width: 10, height: 10 })).toBe(true);
    expect(boundsIntersect(outer, { x: 111, y: 60, width: 10, height: 10 })).toBe(false);

    expect(rotatedBounds(outer, 0)).toEqual(outer);
    const rotated90 = rotatedBounds({ x: 0, y: 0, width: 100, height: 40 }, Math.PI / 2);
    expect(rotated90.x).toBeCloseTo(30, 8);
    expect(rotated90.y).toBeCloseTo(-30, 8);
    expect(rotated90.width).toBeCloseTo(40, 8);
    expect(rotated90.height).toBeCloseTo(100, 8);
  });
});
