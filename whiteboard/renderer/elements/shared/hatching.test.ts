import { describe, expect, it } from 'vitest';
import type { BaseElement, ElementStyle, PointTuple } from '@ext/whiteboard/shared/format';
import type { DrawOp, RoughOp } from '@ext/whiteboard/renderer/core/drawOps';
import { distanceToSegment } from '@ext/whiteboard/renderer/core/geometry';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { diamondElement } from '../diamond';
import { ellipseElement } from '../ellipse';
import { rectangleElement } from '../rectangle';
import { triangleElement } from '../triangle';
import { hachureLines, isInsidePolygon } from './hatching';

const SHAPES = {
  ellipse: ellipseElement,
  rectangle: rectangleElement,
  diamond: diamondElement,
  triangle: triangleElement
};

function drawShape(shape: keyof typeof SHAPES, seed: number, style: Partial<ElementStyle>) {
  const box = { id: 'shape', x: 0, y: 0, width: 180, height: 110, seed };
  const def = SHAPES[shape];
  const el: BaseElement = def.createDefault({ ...box, style: { fill: 'yellow', ...style } });
  return (def.draw as (el: BaseElement, env: unknown) => DrawOp[])(el, createMockMeasureEnv());
}

function opsOfType(ops: DrawOp[], type: 'path' | 'fillSketch'): RoughOp[] {
  return ops
    .flatMap(op => (op.kind === 'rough' ? op.drawable.sets : []))
    .flatMap(set => (set.type === type ? set.ops : []));
}

function samplePoints(ops: RoughOp[]): PointTuple[] {
  const points: PointTuple[] = [];
  for (const { op, data } of ops) {
    const [x0, y0] = points.at(-1) ?? [data[0], data[1]];
    if (op !== 'bcurveTo') {
      points.push([data[0], data[1]]);
      continue;
    }
    for (let t = 0.1; t < 1.05; t += 0.1) {
      const u = 1 - t;
      const at = (from: number, axis: 0 | 1) =>
        u ** 3 * from +
        3 * u * u * t * data[axis] +
        3 * u * t * t * data[axis + 2] +
        t ** 3 * data[axis + 4];
      points.push([at(x0, 0), at(y0, 1)]);
    }
  }
  return points;
}

function distanceOutside(point: PointTuple, outline: PointTuple[]): number {
  if (isInsidePolygon(point, outline)) return 0;
  const [x, y] = point;
  return Math.min(
    ...outline.map(([ax, ay], index) => {
      const [bx, by] = outline[(index + 1) % outline.length];
      return distanceToSegment({ x, y }, { x: ax, y: ay }, { x: bx, y: by });
    })
  );
}

describe('hatching of a hand-drawn shape', () => {
  for (const shape of ['ellipse', 'rectangle', 'diamond', 'triangle'] as const) {
    for (const roughness of [1, 2] as const) {
      it(`stays inside the outline of a ${shape} at roughness ${roughness}`, () => {
        for (let seed = 1; seed <= 12; seed += 1) {
          const ops = drawShape(shape, seed, {
            roughness,
            fillStyle: 'cross-hatch',
            strokeStyle: 'dotted'
          });
          const outline = samplePoints(opsOfType(ops, 'path'));
          const hatching = samplePoints(opsOfType(ops, 'fillSketch'));
          expect(hatching.length).toBeGreaterThan(100);
          const furthest = Math.max(...hatching.map(point => distanceOutside(point, outline)));
          expect(furthest).toBeLessThan(0.5);
        }
      });
    }
  }

  it('stays inside a clean ellipse', () => {
    const ops = drawShape('ellipse', 3, { roughness: 0, fillStyle: 'hachure' });
    const beyond = samplePoints(opsOfType(ops, 'fillSketch')).map(([x, y]) =>
      Math.hypot((x - 90) / 90, (y - 55) / 55)
    );
    expect(Math.max(...beyond)).toBeLessThan(1.01);
  });

  it('draws the same lines for the same seed', () => {
    const style = { roughness: 2, fillStyle: 'hachure' } as const;
    expect(drawShape('ellipse', 9, style)).toEqual(drawShape('ellipse', 9, style));
  });
});

describe('hachureLines', () => {
  it('leaves out the notch of a concave polygon', () => {
    const cup: PointTuple[] = [
      [0, 0],
      [10, 0],
      [10, 20],
      [20, 20],
      [20, 0],
      [30, 0],
      [30, 30],
      [0, 30]
    ];
    expect(hachureLines(cup, 20, 0)).toEqual([
      [
        [0, 10],
        [10, 10]
      ],
      [
        [20, 10],
        [30, 10]
      ]
    ]);
  });
});
