import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  type ArrowElement,
  type BaseElement,
  type DiamondElement,
  type EllipseElement,
  type RectangleElement
} from '@ext/whiteboard/shared/format';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { boundsContainsPoint, rotatedBounds, type Outline } from './geometry';
import {
  DEFAULT_BINDING_GAP,
  computeBinding,
  computeBindingAxis,
  pickBindableTarget,
  resolveBindingPoint
} from './binding';

function makeBoxDef<E extends BaseElement>(
  type: E['type'],
  bindable: boolean,
  getOutline?: (el: E) => Outline
): ElementDefinition<E> {
  return {
    type,
    capabilities: {
      styles: ['stroke', 'fill'],
      bindable,
      labelable: true,
      handles: 'box'
    },
    createDefault: input =>
      ({
        id: input.id,
        type,
        x: input.x,
        y: input.y,
        width: input.width ?? 100,
        height: input.height ?? 80,
        angle: 0,
        seed: input.seed ?? 1,
        groupIds: [],
        style: { ...DEFAULT_ELEMENT_STYLE, ...input.style }
      }) as unknown as E,
    parse: () => null,
    bounds: el => rotatedBounds({ x: el.x, y: el.y, width: el.width, height: el.height }, el.angle),
    hitTest: (el, pt, tolerance) =>
      boundsContainsPoint({ x: el.x, y: el.y, width: el.width, height: el.height }, pt, tolerance),
    outline: getOutline,
    resize: (el, change) => (change.kind === 'box' ? { ...el, ...change.bounds } : el),
    draw: () => []
  };
}

function makeRegistry() {
  const registry = createElementRegistry();
  registry.register(
    makeBoxDef<RectangleElement>('rectangle', true, el => ({
      kind: 'roundedRect',
      x: 0,
      y: 0,
      width: el.width,
      height: el.height,
      radius: el.style.corners === 'round' ? 12 : 0
    }))
  );
  registry.register(
    makeBoxDef<EllipseElement>('ellipse', true, el => ({
      kind: 'ellipse',
      cx: el.width / 2,
      cy: el.height / 2,
      rx: el.width / 2,
      ry: el.height / 2
    }))
  );
  registry.register(
    makeBoxDef<DiamondElement>('diamond', true, el => ({
      kind: 'polygon',
      points: [
        { x: el.width / 2, y: 0 },
        { x: el.width, y: el.height / 2 },
        { x: el.width / 2, y: el.height },
        { x: 0, y: el.height / 2 }
      ]
    }))
  );
  registry.register(makeBoxDef<ArrowElement>('arrow', false));
  return registry;
}

describe('pickBindableTarget', () => {
  it('picks the topmost bindable target within scene tolerance and skips non-bindable or excluded elements', () => {
    const registry = makeRegistry();
    const backRect = registry.require('rectangle').createDefault({
      id: 'r1',
      x: 0,
      y: 0,
      width: 100,
      height: 100
    });
    const frontEllipse = registry.require('ellipse').createDefault({
      id: 'e1',
      x: 40,
      y: 40,
      width: 100,
      height: 100
    });
    const nonBindableArrow = registry.require('arrow').createDefault({
      id: 'a1',
      x: 50,
      y: 50,
      width: 80,
      height: 80
    });
    const elements = [backRect, frontEllipse, nonBindableArrow];

    const hitFront = pickBindableTarget(elements, registry, { x: 90, y: 90 }, 8);
    expect(hitFront?.element.id).toBe('e1');
    expect(hitFront?.binding.mode).toBe('inside');

    // Exclude frontEllipse (e.g. prevent self-binding or dragging off it) -> hits backRect
    const hitBack = pickBindableTarget(elements, registry, { x: 80, y: 80 }, 8, {
      excludeIds: ['e1']
    });
    expect(hitBack?.element.id).toBe('r1');

    // Near outer border within tolerance
    const hitBorder = pickBindableTarget([backRect], registry, { x: 105, y: 50 }, 6);
    expect(hitBorder?.element.id).toBe('r1');
    expect(hitBorder?.binding.mode).toBe('orbit');

    // Outside tolerance -> miss
    expect(pickBindableTarget([backRect], registry, { x: 107, y: 50 }, 6)).toBeUndefined();
  });
});

describe('computeBinding and resolveBindingPoint', () => {
  it('resolves orbit with gap and inside pinned points for rounded-rect, ellipse and polygon outlines', () => {
    const registry = makeRegistry();
    const rectDef = registry.require('rectangle');
    const ellipseDef = registry.require('ellipse');
    const diamondDef = registry.require('diamond');

    const rect: RectangleElement = {
      ...(rectDef.createDefault({
        id: 'r1',
        x: 100,
        y: 100,
        width: 100,
        height: 60
      }) as RectangleElement),
      style: { ...DEFAULT_ELEMENT_STYLE, corners: 'round' }
    };

    // Cardinal right edge orbit
    const rightPt = resolveBindingPoint(
      rect,
      rectDef,
      { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' },
      { gap: 5 }
    );
    expect(rightPt.x).toBeCloseTo(205, 6);
    expect(rightPt.y).toBeCloseTo(130, 6);

    // Corner ray hits rounded corner arc rather than sharp box corner
    const cornerPt = resolveBindingPoint(
      rect,
      rectDef,
      { elementId: 'r1', anchor: [1, 0], mode: 'orbit' },
      { gap: 0 }
    );
    expect(cornerPt.x).toBeLessThan(200);
    expect(cornerPt.y).toBeGreaterThan(100);

    // Inside mode pins exact normalized anchor
    const insidePt = resolveBindingPoint(rect, rectDef, {
      elementId: 'r1',
      anchor: [0.25, 0.5],
      mode: 'inside'
    });
    expect(insidePt).toEqual({ x: 125, y: 130 });

    // Ellipse 45-degree ray: hits (cx + rx/sqrt(2), cy + ry/sqrt(2)) + gap along ray
    const ellipse = ellipseDef.createDefault({
      id: 'e1',
      x: 0,
      y: 0,
      width: 100,
      height: 100
    });
    const diagOrbit = resolveBindingPoint(
      ellipse,
      ellipseDef,
      { elementId: 'e1', anchor: [1, 1], mode: 'orbit' },
      { gap: 10 }
    );
    const expectedR = 50 + 10;
    const invSqrt2 = Math.SQRT1_2;
    expect(diagOrbit.x).toBeCloseTo(50 + expectedR * invSqrt2, 5);
    expect(diagOrbit.y).toBeCloseTo(50 + expectedR * invSqrt2, 5);

    // Diamond polygon: top-right ray from center (50, 40) toward (100, 0) hits edge midpoint (75, 20)
    const diamond = diamondDef.createDefault({
      id: 'd1',
      x: 0,
      y: 0,
      width: 100,
      height: 80
    });
    const diamondHit = resolveBindingPoint(
      diamond,
      diamondDef,
      { elementId: 'd1', anchor: [1, 0], mode: 'orbit' },
      { gap: 0 }
    );
    expect(diamondHit.x).toBeCloseTo(75, 6);
    expect(diamondHit.y).toBeCloseTo(20, 6);
  });

  it('respects rotated targets and handles degenerate sizes and zero rays safely', () => {
    const registry = makeRegistry();
    const rectDef = registry.require('rectangle');

    const rotatedRect: RectangleElement = {
      ...(rectDef.createDefault({
        id: 'rot',
        x: 0,
        y: 0,
        width: 100,
        height: 40
      }) as RectangleElement),
      angle: Math.PI / 2,
      style: { ...DEFAULT_ELEMENT_STYLE, corners: 'sharp' }
    };
    const worldEdge = resolveBindingPoint(
      rotatedRect,
      rectDef,
      { elementId: 'rot', anchor: [1, 0.5], mode: 'orbit' },
      { gap: 0 }
    );
    expect(worldEdge.x).toBeCloseTo(50, 5);
    expect(worldEdge.y).toBeCloseTo(70, 5);

    // Rotated computeBinding & pickBindableTarget agree with unrotated local outline even when bounds() returns rotatedBounds
    const insideRotated = computeBinding(rotatedRect, rectDef, { x: 50, y: 20 }, 6);
    expect(insideRotated.mode).toBe('inside');
    expect(insideRotated.anchor[0]).toBeCloseTo(0.5, 6);
    expect(insideRotated.anchor[1]).toBeCloseTo(0.5, 6);

    const hitRotatedInside = pickBindableTarget([rotatedRect], registry, { x: 50, y: 45 }, 2);
    expect(hitRotatedInside?.element.id).toBe('rot');

    const strippedHigherVersion = {
      id: 'v2-rot',
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 40
    } as unknown as RectangleElement;
    expect(
      pickBindableTarget([strippedHigherVersion], registry, { x: 50, y: 20 }, 2)
    ).toBeUndefined();

    const zeroRect = rectDef.createDefault({
      id: 'zero',
      x: 40,
      y: 60,
      width: 0,
      height: 0
    });
    const binding = computeBinding(zeroRect, rectDef, { x: 40, y: 60 }, 8);
    expect(binding.anchor).toEqual([0.5, 0.5]);
    const zeroOrbit = resolveBindingPoint(zeroRect, rectDef, {
      elementId: 'zero',
      anchor: [0.5, 0.5],
      mode: 'orbit'
    });
    expect(Number.isFinite(zeroOrbit.x)).toBe(true);
    expect(Number.isFinite(zeroOrbit.y)).toBe(true);
    expect(zeroOrbit.x).toBeCloseTo(40 + DEFAULT_BINDING_GAP, 6);
    expect(zeroOrbit.y).toBeCloseTo(60, 6);
  });

  it('computes world-space binding axis accounting for 90-degree target rotation', () => {
    const registry = makeRegistry();
    const rectDef = registry.require('rectangle');

    expect(computeBindingAxis([1, 0.5], 0)).toBe('horizontal');
    expect(computeBindingAxis([0.5, 0], 0)).toBe('vertical');
    expect(computeBindingAxis([1, 0.5], Math.PI / 2)).toBe('vertical');
    expect(computeBindingAxis([0.5, 0], Math.PI / 2)).toBe('horizontal');
    expect(computeBindingAxis([0.5, 0.5], Math.PI / 2)).toBeUndefined();

    // Unrotated right edge -> horizontal; rotated 90 degrees clockwise -> right edge becomes bottom -> vertical
    const rect0 = rectDef.createDefault({ id: 'r0', x: 0, y: 0, width: 100, height: 40 });
    expect(computeBinding(rect0, rectDef, { x: 100, y: 20 }, 6).axis).toBe('horizontal');

    const rect90: RectangleElement = { ...(rect0 as RectangleElement), angle: Math.PI / 2 };
    // Right edge (100, 20) rotated 90 deg around (50, 20) sits at world (50, 70)
    const rotatedHit = computeBinding(rect90, rectDef, { x: 50, y: 70 }, 6);
    expect(rotatedHit.anchor[0]).toBeCloseTo(1, 5);
    expect(rotatedHit.axis).toBe('vertical');
  });
});
