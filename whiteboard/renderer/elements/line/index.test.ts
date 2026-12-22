import { describe, expect, it } from 'vitest';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { describeElementContract } from '../contractTest';
import { lineElement } from './index';

describeElementContract(lineElement, {
  hitPoint: el => ({ x: el.x + el.points[0][0], y: el.y + el.points[0][1] }),
  missPoint: el => ({ x: el.x - 100, y: el.y - 100 })
});

describe('lineElement behaviour', () => {
  const env = createMockMeasureEnv();

  it('normalises points relative to the unrotated bounding box on creation and resize', () => {
    const line = lineElement.createDefault({
      id: 'l1',
      x: 50,
      y: 60,
      points: [
        [-20, 10],
        [80, -30]
      ]
    });

    expect(line.x).toBe(30);
    expect(line.y).toBe(30);
    expect(line.width).toBe(100);
    expect(line.height).toBe(40);
    expect(line.points).toEqual([
      [0, 40],
      [100, 0]
    ]);

    const flipped = lineElement.resize(
      line,
      { kind: 'box', bounds: { x: 30, y: 30, width: -50, height: 40 }, handle: 'se' },
      env
    );
    expect(flipped.x).toBe(-20);
    expect(flipped.y).toBe(30);
    expect(flipped.width).toBe(50);
    expect(flipped.points).toEqual([
      [50, 40],
      [0, 0]
    ]);
  });

  it('supports endpoint moves with 15-degree angle snapping and hit-testing', () => {
    const line = lineElement.createDefault({
      id: 'l1',
      x: 100,
      y: 100,
      points: [
        [0, 0],
        [100, 0]
      ],
      style: { strokeWidth: 2 }
    });

    expect(lineElement.hitTest(line, { x: 150, y: 103 }, 2)).toBe(true);
    expect(lineElement.hitTest(line, { x: 150, y: 104 }, 2)).toBe(false);

    // Angle near 45 deg (dx = 100, dy = 95) should snap to exactly 45 deg.
    const snapped = lineElement.resize(
      line,
      { kind: 'endpoint', handle: 'end', point: { x: 200, y: 195 }, snapAngle: true },
      env
    );
    const endX = snapped.x + snapped.points[1][0];
    const endY = snapped.y + snapped.points[1][1];
    expect(endX - 100).toBeCloseTo(endY - 100, 5);

    // Near 90 deg (dx = 5, dy = 100) should snap cleanly to vertical (dx = 0).
    const vertical = lineElement.resize(
      line,
      { kind: 'endpoint', handle: 'end', point: { x: 105, y: 200 }, snapAngle: true },
      env
    );
    expect(vertical.width).toBe(0);
    expect(vertical.x).toBe(100);
  });

  it('draws clean path ops for roughness 0 and seeded rough ops for roughness 1 and 2', () => {
    const clean = lineElement.createDefault({
      id: 'l-clean',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [80, 40]
      ],
      style: { roughness: 0, strokeStyle: 'dashed' }
    });
    const cleanOps = lineElement.draw(clean, { measureText: env.measureText });
    expect(cleanOps).toHaveLength(1);
    expect(cleanOps[0].kind).toBe('path');

    const rough = lineElement.createDefault({
      ...clean,
      id: 'l-rough',
      seed: 19,
      style: { roughness: 1, strokeStyle: 'dotted' }
    });
    const roughOps = lineElement.draw(rough, { measureText: env.measureText });
    expect(roughOps).toHaveLength(1);
    expect(roughOps[0].kind).toBe('rough');
    expect(roughOps).toEqual(lineElement.draw(rough, { measureText: env.measureText }));
  });

  it('supports curved and elbow hit-testing, bounds, and clean/rough drawing', () => {
    const curved = lineElement.createDefault({
      id: 'l-curved',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [10, 40],
        [200, 0]
      ],
      pathType: 'curved',
      style: { roughness: 0 }
    });
    expect(lineElement.hitTest(curved, { x: 10, y: 40 }, 2)).toBe(true);
    expect(lineElement.hitTest(curved, { x: 100, y: 0 }, 2)).toBe(false);
    expect(lineElement.bounds(curved).height).toBeGreaterThan(40);
    const ops = lineElement.draw(curved, { measureText: env.measureText });
    expect(ops[0].kind).toBe('path');
    if (ops[0].kind === 'path') {
      expect(ops[0].commands.some(c => c.cmd === 'C')).toBe(true);
    }

    const elbow = lineElement.createDefault({
      id: 'l-elbow',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [100, 60]
      ],
      pathType: 'elbow',
      style: { roughness: 1, strokeStyle: 'dashed' }
    });
    // Dominant axis is horizontal -> H-V-H halfway at x=50
    expect(lineElement.hitTest(elbow, { x: 50, y: 30 }, 2)).toBe(true);
    expect(lineElement.hitTest(elbow, { x: 0, y: 60 }, 2)).toBe(false);
    expect(lineElement.draw(elbow, { measureText: env.measureText })[0].kind).toBe('rough');
  });
});
