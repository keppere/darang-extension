import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE } from '@ext/whiteboard/shared/format';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { describeElementContract } from '../contractTest';
import { ellipseElement } from './index';

describeElementContract(ellipseElement, {
  hitPoint: el => ({ x: el.x + el.width / 2, y: el.y }),
  missPoint: el => ({ x: el.x, y: el.y })
});

describe('ellipseElement behaviour', () => {
  const env = createMockMeasureEnv();

  it('respects tolerance on eccentric ellipses and rejects interior when transparent', () => {
    const transparent = ellipseElement.createDefault({
      id: 'e1',
      x: 0,
      y: 0,
      width: 200,
      height: 20,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'transparent', strokeWidth: 2 }
    });

    expect(ellipseElement.hitTest(transparent, { x: 100, y: 10 }, 4)).toBe(false);
    // Top edge at y = 0; strokeHitTolerance = 4 + 1 = 5.
    expect(ellipseElement.hitTest(transparent, { x: 100, y: -5 }, 4)).toBe(true);
    expect(ellipseElement.hitTest(transparent, { x: 100, y: -6 }, 4)).toBe(false);
    expect(ellipseElement.hitTest(transparent, { x: 205, y: 10 }, 4)).toBe(true);
    expect(ellipseElement.hitTest(transparent, { x: 206, y: 10 }, 4)).toBe(false);

    const filled = ellipseElement.createDefault({
      id: 'e2',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: { ...DEFAULT_ELEMENT_STYLE, fill: 'red', strokeWidth: 2 }
    });
    expect(ellipseElement.hitTest(filled, { x: 50, y: 50 }, 0)).toBe(true);
    expect(ellipseElement.hitTest(filled, { x: 2, y: 2 }, 1)).toBe(false);
  });

  it('returns ellipse outline and inscribed textBox', () => {
    const el = ellipseElement.createDefault({ id: 'e1', x: 10, y: 20, width: 100, height: 100 });
    expect(ellipseElement.outline?.(el)).toEqual({
      kind: 'ellipse',
      cx: 50,
      cy: 50,
      rx: 50,
      ry: 50
    });

    const box = ellipseElement.textBox?.(el);
    expect(box).toBeDefined();
    if (box) {
      expect(box.width).toBeCloseTo(100 * Math.SQRT1_2 - 16, 6);
      expect(box.height).toBeCloseTo(100 * Math.SQRT1_2 - 16, 6);
    }
  });

  it('draws cubic bezier path when roughness is 0 and rough ellipse when roughness > 0', () => {
    const clean = ellipseElement.createDefault({
      id: 'e-clean',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      style: { roughness: 0, fill: 'blue', fillStyle: 'solid' }
    });
    const cleanOps = ellipseElement.draw(clean, { measureText: env.measureText });
    expect(cleanOps).toHaveLength(1);
    expect(cleanOps[0].kind).toBe('path');
    if (cleanOps[0].kind === 'path') {
      expect(cleanOps[0].commands.filter(cmd => cmd.cmd === 'C')).toHaveLength(4);
    }

    const rough = ellipseElement.createDefault({
      id: 'e-rough',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      seed: 55,
      style: { roughness: 2, fill: 'blue', fillStyle: 'cross-hatch' }
    });
    const roughOps = ellipseElement.draw(rough, { measureText: env.measureText });
    expect(roughOps).toHaveLength(1);
    expect(roughOps[0].kind).toBe('rough');
  });

  it.each(['dashed', 'dotted'] as const)(
    'draws a %s outline once around, without a tail',
    stroke => {
      for (let seed = 1; seed <= 20; seed += 1) {
        const el = ellipseElement.createDefault({
          id: 'e-tail',
          x: 0,
          y: 0,
          width: 180,
          height: 110,
          seed,
          style: { roughness: 2, strokeStyle: stroke }
        });
        const [op] = ellipseElement.draw(el, env);
        const line = op.kind === 'rough' ? op.drawable.sets.flatMap(set => set.ops) : [];
        const ends = line
          .filter(({ op: kind }) => kind !== 'move')
          .map(({ data }) => data.slice(-2));
        expect(line[0]).toEqual({ op: 'move', data: ends.at(-1) });
        const angles = ends.map(([x, y]) => Math.atan2(y - 55, x - 90));
        const turned = angles.slice(1).map((a, i) => (a - angles[i] + Math.PI * 2) % (Math.PI * 2));
        expect(turned.reduce((sum, a) => sum + a, 0)).toBeLessThan(Math.PI * 2);
      }
    }
  );
});
