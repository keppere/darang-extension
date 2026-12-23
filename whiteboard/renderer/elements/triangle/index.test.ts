import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE } from '@ext/whiteboard/shared/format';
import { computeBinding, resolveBindingPoint } from '@ext/whiteboard/renderer/core/binding';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { describeElementContract } from '../contractTest';
import { createElementRegistry } from '../registry';
import { triangleElement } from './index';

describeElementContract(triangleElement, {
  hitPoint: el => ({ x: el.x + el.width / 2, y: el.y + el.height }),
  missPoint: el => ({ x: el.x, y: el.y })
});

describe('triangleElement behaviour', () => {
  const env = createMockMeasureEnv();

  it('hits edges only when transparent and excludes upper box corners even when filled', () => {
    const transparent = triangleElement.createDefault({
      id: 't1',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'transparent', strokeWidth: 2, corners: 'sharp' }
    });

    expect(triangleElement.hitTest(transparent, { x: 50, y: 50 }, 4)).toBe(false);
    // Midpoint of right slanted edge (50, 0) -> (100, 80) is (75, 40).
    expect(triangleElement.hitTest(transparent, { x: 75, y: 40 }, 2)).toBe(true);
    expect(triangleElement.hitTest(transparent, { x: 50, y: 80 }, 2)).toBe(true);
    expect(triangleElement.hitTest(transparent, { x: 10, y: 10 }, 2)).toBe(false);

    const filled = triangleElement.createDefault({
      id: 't2',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'orange', strokeWidth: 2, corners: 'sharp' }
    });

    expect(triangleElement.hitTest(filled, { x: 50, y: 50 }, 0)).toBe(true);
    expect(triangleElement.hitTest(filled, { x: 10, y: 10 }, 1)).toBe(false);
  });

  it('exposes polygon outline and lower-half textBox inside slanted sides', () => {
    const el = triangleElement.createDefault({ id: 't1', x: 10, y: 20, width: 120, height: 80 });
    expect(triangleElement.outline?.(el)).toEqual({
      kind: 'polygon',
      points: [
        { x: 60, y: 0 },
        { x: 120, y: 80 },
        { x: 0, y: 80 }
      ]
    });

    const box = triangleElement.textBox?.(el);
    expect(box).toEqual({
      x: 38,
      y: 48,
      width: 44,
      height: 24
    });

    // Top corners of the textBox must stay strictly inside the slanted sides.
    if (box) {
      const fTop = box.y / el.height;
      const leftEdgeAtTop = (el.width / 2) * (1 - fTop);
      const rightEdgeAtTop = (el.width / 2) * (1 + fTop);
      expect(box.x).toBeGreaterThan(leftEdgeAtTop);
      expect(box.x + box.width).toBeLessThan(rightEdgeAtTop);
      expect(box.y + box.height).toBeLessThan(el.height);
    }
  });

  it('supports arrow orbit binding onto its slanted outline', () => {
    const reg = createElementRegistry();
    reg.register(triangleElement);
    const tri = triangleElement.createDefault({
      id: 'tri-bind',
      x: 0,
      y: 0,
      width: 100,
      height: 80
    });

    // Right midpoint probe (75, 40) lies right on the slanted side; orbit binding resolves along center->probe ray.
    const binding = computeBinding(tri, triangleElement, { x: 75, y: 40 }, 6);
    expect(binding.mode).toBe('orbit');
    const resolved = resolveBindingPoint(tri, triangleElement, binding, { gap: 0 });
    expect(resolved.x).toBeCloseTo(75, 4);
    expect(resolved.y).toBeCloseTo(40, 4);
  });

  it('supports clean, sketch and cartoon rendering with stable seeds and rounded corners', () => {
    const clean = triangleElement.createDefault({
      id: 't-clean',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      style: { roughness: 0, corners: 'round', fill: 'purple', fillStyle: 'solid' }
    });
    const cleanOps = triangleElement.draw(clean, { measureText: env.measureText });
    expect(cleanOps).toHaveLength(1);
    expect(cleanOps[0].kind).toBe('path');
    if (cleanOps[0].kind === 'path') {
      expect(cleanOps[0].commands.some(cmd => cmd.cmd === 'Q')).toBe(true);
    }

    const sketch1 = triangleElement.createDefault({
      id: 't-s1',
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
    const sketch2 = triangleElement.createDefault({ ...sketch1, id: 't-s2', seed: 77 });
    expect(triangleElement.draw(sketch1, { measureText: env.measureText })).toEqual(
      triangleElement.draw(sketch2, { measureText: env.measureText })
    );
  });

  it('keeps rounded corner endpoints collinear with triangle edges on wide and tall triangles', () => {
    for (const [width, height] of [
      [400, 100],
      [100, 400]
    ]) {
      const triangle = triangleElement.createDefault({
        id: `t-${width}x${height}`,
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
      const ops = triangleElement.draw(triangle, { measureText: env.measureText });
      expect(ops[0].kind).toBe('path');
      if (ops[0].kind === 'path') {
        const start = ops[0].commands[0];
        const edgeEnd = ops[0].commands[1];
        expect(start.cmd).toBe('M');
        expect(edgeEnd.cmd).toBe('L');
        if (start.cmd === 'M' && edgeEnd.cmd === 'L') {
          // Right slanted edge satisfies y = ((x - w/2) / (w/2)) * h.
          expect(start.y).toBeCloseTo(((start.x - width / 2) / (width / 2)) * height, 6);
          expect(edgeEnd.y).toBeCloseTo(((edgeEnd.x - width / 2) / (width / 2)) * height, 6);
        }
      }
      expect(triangleElement.hitTest(triangle, { x: width * 0.75, y: height * 0.5 }, 1)).toBe(true);
    }
  });
});
