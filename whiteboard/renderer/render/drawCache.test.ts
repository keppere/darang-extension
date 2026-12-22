import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  type LineElement,
  type RectangleElement
} from '@ext/whiteboard/shared/format';
import { parseRectangleElement } from '@ext/whiteboard/shared/parse';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { lineElement } from '@ext/whiteboard/renderer/elements/line';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { createDrawCache } from './drawCache';

const fakeRectDef: ElementDefinition<RectangleElement> = {
  type: 'rectangle',
  capabilities: { styles: ['stroke', 'fill'], bindable: true, labelable: true, handles: 'box' },
  createDefault: input => ({
    id: input.id,
    type: 'rectangle',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 60,
    angle: 0,
    seed: input.seed ?? 1,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, ...input.style }
  }),
  parse: parseRectangleElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: () => false,
  resize: el => el,
  draw: el => [
    {
      kind: 'path',
      commands: [
        { cmd: 'M', x: 0, y: 0 },
        { cmd: 'L', x: el.width, y: 0 }
      ],
      stroke: el.style.stroke
    }
  ]
};

describe('createDrawCache', () => {
  it('hits cache across translations and misses when size, style or labelBox changes', () => {
    const drawSpy = vi.spyOn(fakeRectDef, 'draw');
    const cache = createDrawCache();
    const env = createMockMeasureEnv();
    const el = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 20, width: 100, height: 60 });

    const ops1 = cache.getOps(el, fakeRectDef, { measureText: env.measureText });
    expect(drawSpy).toHaveBeenCalledTimes(1);

    // Move only: cache hit!
    const moved = { ...el, x: 250, y: 310 };
    const ops2 = cache.getOps(moved, fakeRectDef, { measureText: env.measureText });
    expect(ops2).toBe(ops1);
    expect(drawSpy).toHaveBeenCalledTimes(1);

    // Resize: cache miss
    const resized = { ...moved, width: 150 };
    cache.getOps(resized, fakeRectDef, { measureText: env.measureText });
    expect(drawSpy).toHaveBeenCalledTimes(2);

    // Style change: cache miss
    const restyled = { ...resized, style: { ...resized.style, stroke: 'blue' as const } };
    cache.getOps(restyled, fakeRectDef, { measureText: env.measureText });
    expect(drawSpy).toHaveBeenCalledTimes(3);

    // LabelBox change: cache miss
    cache.getOps(restyled, fakeRectDef, {
      measureText: env.measureText,
      labelBox: { x: 10, y: 10, width: 30, height: 20 }
    });
    expect(drawSpy).toHaveBeenCalledTimes(4);

    // Prune and clear
    cache.prune(new Set(['other']));
    expect(cache.size()).toBe(0);

    cache.getOps(restyled, fakeRectDef, { measureText: env.measureText });
    expect(cache.size()).toBe(1);
    cache.clear();
    expect(cache.size()).toBe(0);
    drawSpy.mockRestore();
  });

  it('hits cache regardless of style key insertion order', () => {
    const drawSpy = vi.spyOn(fakeRectDef, 'draw');
    const cache = createDrawCache();
    const env = createMockMeasureEnv();
    const elA = fakeRectDef.createDefault({ id: 'r1', x: 0, y: 0 });
    const elB: RectangleElement = {
      ...elA,
      style: {
        corners: elA.style.corners,
        roughness: elA.style.roughness,
        strokeStyle: elA.style.strokeStyle,
        strokeWidth: elA.style.strokeWidth,
        fillStyle: elA.style.fillStyle,
        fill: elA.style.fill,
        stroke: elA.style.stroke
      }
    };

    const opsA = cache.getOps(elA, fakeRectDef, { measureText: env.measureText });
    const opsB = cache.getOps(elB, fakeRectDef, { measureText: env.measureText });
    expect(opsB).toBe(opsA);
    expect(drawSpy).toHaveBeenCalledTimes(1);
    drawSpy.mockRestore();
  });

  it('invalidates cache when an interior point of a multi-point line changes within the same bounding box', () => {
    const cache = createDrawCache();
    const env = createMockMeasureEnv();
    const lineA: LineElement = lineElement.createDefault({
      id: 'l-cache',
      x: 0,
      y: 0,
      pathType: 'curved',
      points: [
        [0, 0],
        [40, 60],
        [160, -20],
        [200, 80]
      ]
    });
    const lineB: LineElement = {
      ...lineA,
      points: [
        [0, 0],
        [80, 60],
        [160, -20],
        [200, 80]
      ]
    };

    const opsA = cache.getOps(lineA, lineElement, { measureText: env.measureText });
    const opsB = cache.getOps(lineB, lineElement, { measureText: env.measureText });
    expect(opsB).not.toBe(opsA);
  });
});
