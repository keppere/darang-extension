import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ELEMENT_STYLE, type RectangleElement } from '@ext/whiteboard/shared/format';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { rotatedBounds } from './geometry';
import { buildSnapTargets, snapMove, snapResize } from './snapping';

function makeRect(id: string, x: number, y: number, width = 100, height = 60): RectangleElement {
  return {
    id,
    type: 'rectangle',
    x,
    y,
    width,
    height,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  };
}

function makeRegistry() {
  const registry = createElementRegistry();
  const rectDef: ElementDefinition<RectangleElement> = {
    type: 'rectangle',
    capabilities: {
      styles: ['stroke'],
      bindable: true,
      labelable: true,
      handles: 'box'
    },
    createDefault: input => makeRect(input.id, input.x, input.y, input.width, input.height),
    parse: () => null,
    bounds: el => rotatedBounds({ x: el.x, y: el.y, width: el.width, height: el.height }, el.angle),
    hitTest: () => true,
    resize: (el, change) => (change.kind === 'box' ? { ...el, ...change.bounds } : el),
    draw: () => []
  };
  registry.register(rectDef);
  return registry;
}

describe('snapMove', () => {
  it('snaps moving edges and centres independently and returns spanned guides', () => {
    const registry = makeRegistry();
    const targetA = makeRect('a', 100, 20, 80, 40); // x: [100, 140, 180], y: [20, 40, 60]
    const targetB = makeRect('b', 300, 200, 100, 60); // x: [300, 350, 400], y: [200, 230, 260]
    const moving = makeRect('m', 103, 198, 60, 64); // centerY = 230 -> matches targetB centerY!

    const res = snapMove(
      { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      [targetA, targetB, moving],
      registry,
      {
        zoom: 1,
        tolerancePx: 8,
        excludeIds: ['m']
      }
    );

    expect(res.dx).toBe(-3);
    expect(res.dy).toBe(0);
    expect(res.bounds).toEqual({ x: 100, y: 198, width: 60, height: 64 });
    expect(res.guides).toEqual([
      { axis: 'x', position: 100, start: 20, end: 262 },
      { axis: 'y', position: 230, start: 100, end: 400 }
    ]);
  });

  it('scales tolerance by zoom, filters to visible viewportBounds and obeys disabled flag', () => {
    const registry = makeRegistry();
    const visible = makeRect('vis', 200, 100, 50, 50);
    const offscreen = makeRect('off', 5000, 103, 50, 50);
    const moving = { x: 194, y: 103, width: 50, height: 50 };

    // At zoom=2 with tolerancePx=8 -> scene tolerance is 4px, so 6px / 5px gaps do not snap
    const zoomedIn = snapMove(
      { x: 194, y: 105, width: 50, height: 50 },
      [visible, offscreen],
      registry,
      {
        zoom: 2,
        tolerancePx: 8,
        viewportBounds: { x: 0, y: 0, width: 1000, height: 1000 }
      }
    );
    expect(zoomedIn).toEqual({
      dx: 0,
      dy: 0,
      bounds: { x: 194, y: 105, width: 50, height: 50 },
      guides: []
    });

    // At zoom=0.5 with tolerancePx=8 -> scene tolerance is 16px, snaps within viewport
    const zoomedOut = snapMove(moving, [visible, offscreen], registry, {
      zoom: 0.5,
      tolerancePx: 8,
      viewportBounds: { x: 0, y: 0, width: 1000, height: 1000 }
    });
    expect(zoomedOut.dx).toBe(6);
    expect(zoomedOut.dy).toBe(-3);

    // Offscreen element was excluded by viewportBounds; verify offscreen-only doesn't snap
    const culled = snapMove(
      { x: 10, y: 103, width: 50, height: 50 },
      [visible, offscreen],
      registry,
      {
        zoom: 1,
        tolerancePx: 8,
        viewportBounds: { x: 0, y: 0, width: 100, height: 200 }
      }
    );
    expect(culled.guides).toEqual([]);

    // Disabled flag turns snapping off completely
    const disabled = snapMove(moving, [visible], registry, {
      zoom: 0.5,
      tolerancePx: 8,
      disabled: true
    });
    expect(disabled).toEqual({ dx: 0, dy: 0, bounds: moving, guides: [] });
  });
});

describe('snapResize', () => {
  it('snaps only the active resize edges while preserving anchored edges', () => {
    const registry = makeRegistry();
    const target = makeRect('t', 200, 300, 80, 40); // x: [200, 240, 280], y: [300, 320, 340]

    // Dragging 'se' handle near target's centerX (240) and top (300)
    const draft = { x: 100, y: 100, width: 137, height: 198 }; // right=237, bottom=298
    const res = snapResize(draft, [target], registry, {
      zoom: 1,
      tolerancePx: 8,
      handle: 'se'
    });

    expect(res.dx).toBe(3);
    expect(res.dy).toBe(2);
    expect(res.bounds).toEqual({ x: 100, y: 100, width: 140, height: 200 });
    expect(res.guides).toEqual([
      { axis: 'x', position: 240, start: 100, end: 340 },
      { axis: 'y', position: 300, start: 100, end: 280 }
    ]);
  });

  it('supports fromCenter and preserveAspect resize snapping', () => {
    const registry = makeRegistry();
    const target = makeRect('t', 300, 0, 100, 100);
    const draft = { x: 102, y: 100, width: 196, height: 100 }; // right = 298, center = 200

    const centered = snapResize(draft, [target], registry, {
      zoom: 1,
      tolerancePx: 8,
      handle: 'e',
      fromCenter: true
    });
    expect(centered.bounds).toEqual({ x: 100, y: 100, width: 200, height: 100 });

    const aspectDraft = { x: 100, y: 100, width: 197, height: 100 }; // right = 297, aspect ~1.97
    const aspectSnapped = snapResize(aspectDraft, [target], registry, {
      zoom: 1,
      tolerancePx: 8,
      handle: 'se',
      preserveAspect: true
    });
    expect(aspectSnapped.bounds.x + aspectSnapped.bounds.width).toBeCloseTo(300, 6);
    expect(aspectSnapped.bounds.width / aspectSnapped.bounds.height).toBeCloseTo(1.97, 4);
  });

  it('reuses precomputed targets across 1,000 elements', () => {
    // Guards against rebuilding targets per move; counts reads not wall time to avoid load flakes.
    const measureMoveWork = (elementCount: number) => {
      const registry = makeRegistry();
      const getDefSpy = vi.spyOn(registry, 'get');
      const elements: RectangleElement[] = [];
      for (let i = 0; i < elementCount; i += 1) {
        elements.push(makeRect(`el-${i}`, (i % 50) * 120, Math.floor(i / 50) * 90, 80, 50));
      }

      const targets = buildSnapTargets(elements, registry, { excludeIds: ['el-0'] });
      expect(getDefSpy).toHaveBeenCalledTimes(elementCount - 1);
      getDefSpy.mockClear();

      let elementReads = 0;
      const trackedElements = new Proxy(elements, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            elementReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        }
      });

      for (let step = 0; step < 20; step += 1) {
        const res = snapMove(
          { x: 118 + step * 0.2, y: 88, width: 80, height: 50 },
          trackedElements,
          registry,
          {
            zoom: 1,
            tolerancePx: 8,
            targets
          }
        );
        expect(res.bounds.x).toBeCloseTo(120, 6);
        expect(res.bounds.y).toBeCloseTo(90, 6);
      }

      return { registryLookups: getDefSpy.mock.calls.length, elementReads };
    };

    const small = measureMoveWork(100);
    const large = measureMoveWork(1000);

    expect(small).toEqual({ registryLookups: 0, elementReads: 0 });
    expect(large).toEqual(small);
  });

  it('snaps rotated elements using scene AABB without double-rotating and honours exact tolerance boundary', () => {
    const registry = makeRegistry();
    const rotatedTarget: RectangleElement = {
      ...makeRect('rot', 0, 0, 100, 40),
      angle: Math.PI / 4
    };
    const realBounds = rotatedBounds({ x: 0, y: 0, width: 100, height: 40 }, Math.PI / 4);

    // Within tolerance of the real rotated left edge when registry supplies rotatedBounds
    const snappedRotated = snapMove(
      { x: realBounds.x + 2, y: 500, width: 10, height: 10 },
      [rotatedTarget],
      registry,
      { zoom: 1, tolerancePx: 8 }
    );
    expect(snappedRotated.dx).toBeCloseTo(-2, 6);
    expect(snappedRotated.guides).toHaveLength(1);

    // Without registry, raw bounds still rotate once accurately
    const snappedFallback = snapMove(
      { x: realBounds.x + 2, y: 500, width: 10, height: 10 },
      [rotatedTarget],
      undefined,
      { zoom: 1, tolerancePx: 8 }
    );
    expect(snappedFallback.dx).toBeCloseTo(-2, 6);

    // Exact boundary distance === tolerancePx / zoom (8px) still snaps; > tolerance does not
    const edgeTarget = makeRect('edge', 100, 100, 100, 60);
    const exactBoundary = snapMove(
      { x: 108, y: 300, width: 10, height: 50 },
      [edgeTarget],
      registry,
      { zoom: 1, tolerancePx: 8 }
    );
    expect(exactBoundary.dx).toBe(-8);
    expect(exactBoundary.guides).toEqual([{ axis: 'x', position: 100, start: 100, end: 350 }]);

    const beyondBoundary = snapMove(
      { x: 108.1, y: 300, width: 10, height: 50 },
      [edgeTarget],
      registry,
      { zoom: 1, tolerancePx: 8 }
    );
    expect(beyondBoundary.dx).toBe(0);
    expect(beyondBoundary.guides).toEqual([]);
  });
});
