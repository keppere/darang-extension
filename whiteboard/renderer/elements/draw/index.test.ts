import { describe, expect, it } from 'vitest';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { describeElementContract } from '../contractTest';
import { drawElement } from './index';
import { simplifyDrawElement, simplifyStrokePoints } from './simplify';

describeElementContract(drawElement, {
  createInput: {
    points: [
      [0, 0],
      [20, 10],
      [40, 5]
    ]
  },
  hitPoint: el => ({ x: el.x + el.points[0][0], y: el.y + el.points[0][1] }),
  missPoint: el => ({ x: el.x - 100, y: el.y - 100 })
});

describe('drawElement behaviour', () => {
  const env = createMockMeasureEnv();

  it('renders perfect-freehand contour ops for multi-point strokes, taps and pressures', () => {
    const stroke = drawElement.createDefault({
      id: 'dr1',
      x: 10,
      y: 20,
      points: [
        [0, 0],
        [20, 15],
        [45, 5],
        [70, 20]
      ],
      style: { stroke: 'purple', strokeWidth: 3 }
    });
    const ops = drawElement.draw(stroke, { measureText: env.measureText });
    expect(ops).toHaveLength(1);
    expect(ops[0].kind).toBe('contour');
    if (ops[0].kind === 'contour') {
      expect(ops[0].color).toBe('purple');
      expect(ops[0].points.length).toBeGreaterThan(4);
    }

    const singleTap = drawElement.createDefault({ id: 'dr-tap', x: 5, y: 5 });
    const tapOps = drawElement.draw(singleTap, { measureText: env.measureText });
    expect(tapOps).toHaveLength(1);
    expect(tapOps[0].kind).toBe('contour');

    const pressured = {
      ...stroke,
      pressures: [0.1, 0.5, 0.9, 0.2]
    };
    const pressuredOps = drawElement.draw(pressured, { measureText: env.measureText });
    expect(pressuredOps).toHaveLength(1);
    expect(pressuredOps).not.toEqual(ops);
  });

  it('hit-tests along stroke and resizes points immutably with flips while keeping pressures', () => {
    const stroke = {
      ...drawElement.createDefault({
        id: 'dr2',
        x: 0,
        y: 0,
        points: [
          [0, 0],
          [50, 0],
          [100, 40]
        ],
        style: { strokeWidth: 2 }
      }),
      pressures: [0.2, 0.6, 0.9]
    };

    expect(drawElement.hitTest(stroke, { x: 25, y: 2 }, 4)).toBe(true);
    expect(drawElement.hitTest(stroke, { x: 25, y: 25 }, 4)).toBe(false);

    const flipped = drawElement.resize(
      stroke,
      { kind: 'box', bounds: { x: 0, y: 0, width: -50, height: 80 }, handle: 'se' },
      env
    );
    expect(flipped.x).toBe(-50);
    expect(flipped.width).toBe(50);
    expect(flipped.height).toBe(80);
    expect(flipped.points[0][0]).toBe(50);
    expect(flipped.points[2][0]).toBe(0);
    expect(flipped.points[2][1]).toBe(80);
    expect(flipped.pressures).toEqual([0.2, 0.6, 0.9]);
  });

  it('simplifies finished pen strokes while preserving corners and matching pressures', () => {
    const collinear = simplifyStrokePoints(
      [
        [0, 0],
        [10, 0.1],
        [20, 0],
        [30, -0.1],
        [40, 0],
        [40, 30]
      ],
      [0.1, 0.2, 0.3, 0.4, 0.5, 0.9],
      0.5
    );

    expect(collinear.points).toEqual([
      [0, 0],
      [40, 0],
      [40, 30]
    ]);
    expect(collinear.pressures).toEqual([0.1, 0.5, 0.9]);

    const el = {
      ...drawElement.createDefault({
        id: 'dr-simp',
        x: 0,
        y: 0,
        points: [
          [0, 0],
          [10, 0],
          [20, 0]
        ]
      }),
      pressures: [0.2, 0.5, 0.8]
    };
    const simplifiedEl = simplifyDrawElement(el, 0.5);
    expect(simplifiedEl.points).toEqual([
      [0, 0],
      [20, 0]
    ]);
    expect(simplifiedEl.pressures).toEqual([0.2, 0.8]);

    // When simplification removes an interior bounding-box extremum, bounds and offsets re-normalise.
    const peaked = drawElement.createDefault({
      id: 'dr-peak',
      x: 10,
      y: 20,
      points: [
        [0, 0.4],
        [50, 0],
        [100, 0.4]
      ]
    });
    const renormalized = simplifyDrawElement(peaked, 0.5);
    expect(renormalized.x).toBe(10);
    expect(renormalized.y).toBeCloseTo(20.4, 6);
    expect(renormalized.width).toBe(100);
    expect(renormalized.height).toBe(0);
    expect(renormalized.points).toEqual([
      [0, 0],
      [100, 0]
    ]);
  });
});
