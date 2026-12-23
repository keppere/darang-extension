import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE } from '@ext/whiteboard/shared/format';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { describeElementContract } from '../contractTest';
import { diamondElement } from './index';

describeElementContract(diamondElement, {
  hitPoint: el => ({ x: el.x + el.width / 2, y: el.y }),
  missPoint: el => ({ x: el.x, y: el.y })
});

describe('diamondElement behaviour', () => {
  const env = createMockMeasureEnv();

  it('hits edges only when transparent and excludes outer box corners even when filled', () => {
    const transparent = diamondElement.createDefault({
      id: 'd1',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'transparent', strokeWidth: 2, corners: 'sharp' }
    });

    expect(diamondElement.hitTest(transparent, { x: 50, y: 40 }, 4)).toBe(false);
    // Midpoint of top-right edge is (75, 20).
    expect(diamondElement.hitTest(transparent, { x: 75, y: 20 }, 2)).toBe(true);
    expect(diamondElement.hitTest(transparent, { x: 5, y: 5 }, 2)).toBe(false);

    const filled = diamondElement.createDefault({
      id: 'd2',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'orange', strokeWidth: 2, corners: 'sharp' }
    });

    expect(diamondElement.hitTest(filled, { x: 50, y: 40 }, 0)).toBe(true);
    expect(diamondElement.hitTest(filled, { x: 2, y: 2 }, 1)).toBe(false);
  });

  it('exposes polygon outline and inscribed textBox', () => {
    const el = diamondElement.createDefault({ id: 'd1', x: 10, y: 20, width: 120, height: 80 });
    expect(diamondElement.outline?.(el)).toEqual({
      kind: 'polygon',
      points: [
        { x: 60, y: 0 },
        { x: 120, y: 40 },
        { x: 60, y: 80 },
        { x: 0, y: 40 }
      ]
    });
    expect(diamondElement.textBox?.(el)).toEqual({
      x: 38,
      y: 28,
      width: 44,
      height: 24
    });
  });

  it('supports clean, sketch and cartoon rendering with stable seeds and rounded corners', () => {
    const clean = diamondElement.createDefault({
      id: 'd-clean',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      style: { roughness: 0, corners: 'round', fill: 'purple', fillStyle: 'solid' }
    });
    const cleanOps = diamondElement.draw(clean, { measureText: env.measureText });
    expect(cleanOps).toHaveLength(1);
    expect(cleanOps[0].kind).toBe('path');
    if (cleanOps[0].kind === 'path') {
      expect(cleanOps[0].commands.some(cmd => cmd.cmd === 'Q')).toBe(true);
    }

    const sketch1 = diamondElement.createDefault({
      id: 'd-s1',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      seed: 77,
      style: {
        roughness: 1,
        corners: 'sharp',
        strokeStyle: 'dotted',
        fill: 'blue',
        fillStyle: 'hachure'
      }
    });
    const sketch2 = diamondElement.createDefault({ ...sketch1, id: 'd-s2', seed: 77 });
    expect(diamondElement.draw(sketch1, { measureText: env.measureText })).toEqual(
      diamondElement.draw(sketch2, { measureText: env.measureText })
    );
  });

  it('keeps rounded corner endpoints collinear with diamond edges on wide and tall diamonds', () => {
    for (const [width, height] of [
      [400, 100],
      [100, 400]
    ]) {
      const diamond = diamondElement.createDefault({
        id: `d-${width}x${height}`,
        x: 0,
        y: 0,
        width,
        height,
        style: {
          roughness: 0,
          corners: 'round',
          fill: 'orange',
          fillStyle: 'solid',
          strokeWidth: 2
        }
      });
      const ops = diamondElement.draw(diamond, { measureText: env.measureText });
      expect(ops[0].kind).toBe('path');
      if (ops[0].kind === 'path') {
        const start = ops[0].commands[0];
        const edgeEnd = ops[0].commands[1];
        expect(start.cmd).toBe('M');
        expect(edgeEnd.cmd).toBe('L');
        if (start.cmd === 'M' && edgeEnd.cmd === 'L') {
          // Every point on the top-right diamond edge satisfies y = ((x - w/2) / (w/2)) * (h/2).
          expect(start.y).toBeCloseTo(((start.x - width / 2) / (width / 2)) * (height / 2), 6);
          expect(edgeEnd.y).toBeCloseTo(((edgeEnd.x - width / 2) / (width / 2)) * (height / 2), 6);
        }
      }
      // Point on the straight top-right edge midpoint stays hit-testable.
      expect(diamondElement.hitTest(diamond, { x: width * 0.75, y: height * 0.25 }, 1)).toBe(true);
    }
  });
});
