import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE } from '@ext/whiteboard/shared/format';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { describeElementContract } from '../contractTest';
import { rectangleElement } from './index';

describeElementContract(rectangleElement, {
  hitPoint: el => ({ x: el.x, y: el.y + el.height / 2 }),
  missPoint: el => ({ x: el.x - 100, y: el.y - 100 })
});

describe('rectangleElement behaviour', () => {
  const env = createMockMeasureEnv();

  it('hits stroke only when fill is transparent and hits interior when filled', () => {
    const transparentRect = rectangleElement.createDefault({
      id: 'r1',
      x: 10,
      y: 20,
      width: 100,
      height: 60,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'transparent', strokeWidth: 2, corners: 'sharp' }
    });

    expect(rectangleElement.hitTest(transparentRect, { x: 60, y: 50 }, 4)).toBe(false);
    expect(rectangleElement.hitTest(transparentRect, { x: 10, y: 50 }, 4)).toBe(true);
    // strokeHitTolerance = 4 + 2/2 = 5
    expect(rectangleElement.hitTest(transparentRect, { x: 5, y: 50 }, 4)).toBe(true);
    expect(rectangleElement.hitTest(transparentRect, { x: 4, y: 50 }, 4)).toBe(false);

    const filledRect = rectangleElement.createDefault({
      id: 'r2',
      x: 10,
      y: 20,
      width: 100,
      height: 60,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'blue', strokeWidth: 2, corners: 'round' }
    });

    expect(rectangleElement.hitTest(filledRect, { x: 60, y: 50 }, 0)).toBe(true);
    // Outer square corner (10, 20) sits outside the rounded corner arc (r = 15).
    expect(rectangleElement.hitTest(filledRect, { x: 10, y: 20 }, 1)).toBe(false);
  });

  it('provides roundedRect outline and inset textBox', () => {
    const rounded = rectangleElement.createDefault({
      id: 'r1',
      x: 10,
      y: 20,
      width: 120,
      height: 80,
      style: { corners: 'round' }
    });
    expect(rectangleElement.outline?.(rounded)).toEqual({
      kind: 'roundedRect',
      x: 0,
      y: 0,
      width: 120,
      height: 80,
      radius: 20
    });
    expect(rectangleElement.textBox?.(rounded)).toEqual({
      x: 8,
      y: 8,
      width: 104,
      height: 64
    });

    const sharp = rectangleElement.createDefault({
      id: 'r2',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      style: { corners: 'sharp' }
    });
    expect(rectangleElement.outline?.(sharp)).toEqual({
      kind: 'roundedRect',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      radius: 0
    });
    expect(rectangleElement.textBox?.(sharp)).toEqual({ x: 5, y: 5, width: 0, height: 0 });
  });

  it('resizes with flips, preserveAspect and fromCenter', () => {
    const el = rectangleElement.createDefault({ id: 'r1', x: 100, y: 100, width: 100, height: 50 });

    const flipped = rectangleElement.resize(
      el,
      { kind: 'box', bounds: { x: 100, y: 100, width: -40, height: -20 }, handle: 'se' },
      env
    );
    expect(rectangleElement.bounds(flipped)).toEqual({ x: 60, y: 80, width: 40, height: 20 });

    const aspectLocked = rectangleElement.resize(
      el,
      {
        kind: 'box',
        bounds: { x: 100, y: 100, width: 150, height: 100 },
        handle: 'se',
        preserveAspect: true
      },
      env
    );
    expect(rectangleElement.bounds(aspectLocked)).toEqual({
      x: 100,
      y: 100,
      width: 200,
      height: 100
    });

    const centered = rectangleElement.resize(
      el,
      {
        kind: 'box',
        bounds: { x: 100, y: 100, width: 120, height: 70 },
        handle: 'se',
        fromCenter: true
      },
      env
    );
    expect(rectangleElement.bounds(centered)).toEqual({
      x: 80,
      y: 80,
      width: 140,
      height: 90
    });

    // Raw signed bounds with flip + preserveAspect + fromCenter applied once.
    const flippedAspect = rectangleElement.resize(
      el,
      {
        kind: 'box',
        bounds: { x: 100, y: 100, width: -30, height: -20 },
        handle: 'se',
        preserveAspect: true
      },
      env
    );
    expect(rectangleElement.bounds(flippedAspect)).toEqual({
      x: 60,
      y: 80,
      width: 40,
      height: 20
    });

    const flippedCentered = rectangleElement.resize(
      el,
      {
        kind: 'box',
        bounds: { x: 100, y: 100, width: -20, height: 50 },
        handle: 'e',
        fromCenter: true,
        preserveAspect: true
      },
      env
    );
    // Center of el is (150, 125); raw right edge moved to 80 -> width 140, height 70 centered at (150, 125).
    expect(rectangleElement.bounds(flippedCentered)).toEqual({
      x: 80,
      y: 90,
      width: 140,
      height: 70
    });
  });

  it('draws clean path ops for roughness 0 and deterministic rough ops for roughness 1 and 2', () => {
    const clean = rectangleElement.createDefault({
      id: 'r-clean',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      style: { roughness: 0, fill: 'green', fillStyle: 'solid', corners: 'sharp' }
    });
    const cleanOps = rectangleElement.draw(clean, { measureText: env.measureText });
    expect(cleanOps).toHaveLength(1);
    expect(cleanOps[0].kind).toBe('path');

    const cleanHachure = rectangleElement.createDefault({
      id: 'r-clean-hatch',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      style: { roughness: 0, fill: 'green', fillStyle: 'cross-hatch', corners: 'round' }
    });
    const hatchOps = rectangleElement.draw(cleanHachure, { measureText: env.measureText });
    expect(hatchOps.map(op => op.kind)).toEqual(['rough', 'path']);
    if (hatchOps[0].kind === 'rough') {
      expect(hatchOps[0].stroke).toBeUndefined();
      expect(hatchOps[0].fill).toBe('green');
      expect(hatchOps[0].drawable.sets.some(set => set.type === 'fillSketch')).toBe(true);
    }

    const sketchA = rectangleElement.createDefault({
      id: 'r-sketch',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      seed: 123,
      style: { roughness: 1, strokeStyle: 'dashed', fill: 'yellow', fillStyle: 'hachure' }
    });
    const sketchB = rectangleElement.createDefault({
      ...sketchA,
      id: 'r-sketch-b',
      seed: 123
    });
    const cartoon = rectangleElement.createDefault({
      ...sketchA,
      id: 'r-cartoon',
      seed: 999,
      style: { ...sketchA.style, roughness: 2 }
    });

    const opsA = rectangleElement.draw(sketchA, { measureText: env.measureText });
    const opsB = rectangleElement.draw(sketchB, { measureText: env.measureText });
    const opsCartoon = rectangleElement.draw(cartoon, { measureText: env.measureText });

    expect(opsA[0].kind).toBe('rough');
    expect(opsA).toEqual(opsB);
    expect(opsCartoon[0].kind).toBe('rough');
    expect(opsCartoon).not.toEqual(opsA);
  });
});
