import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  type ArrowElement,
  type LineElement,
  type RectangleElement,
  type TextElement,
  type UnknownElement
} from '@ext/whiteboard/shared/format';
import {
  arrowElement,
  diamondElement,
  drawElement,
  ellipseElement,
  lineElement,
  rectangleElement,
  registerBuiltInElements,
  textElement,
  triangleElement
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { resolveBindingPoint } from './binding';
import { boundsCenter } from './geometry';
import {
  ROTATION_SNAP_STEP_RAD,
  TWO_PI,
  buildRotatedSelectionElements,
  canRotateSelection,
  computeRotationDelta,
  getSelectionRotationFrame,
  isMultipleOf90Degrees,
  normalizeAngle,
  rotateElementAroundCenter
} from './rotation';
import { createMockMeasureEnv } from './testContext';

function makeRegistry() {
  const registry = createElementRegistry();
  registerBuiltInElements(registry);
  return registry;
}

describe('rotation core maths', () => {
  it('normalizes angles into [0, 2π) and detects 90-degree multiples', () => {
    expect(normalizeAngle(0)).toBe(0);
    expect(normalizeAngle(-0)).toBe(0);
    expect(normalizeAngle(TWO_PI)).toBe(0);
    expect(normalizeAngle(-Math.PI / 2)).toBeCloseTo((3 * Math.PI) / 2, 10);
    expect(normalizeAngle(Math.PI * 5)).toBeCloseTo(Math.PI, 10);
    expect(normalizeAngle(Number.NaN)).toBe(0);

    expect(isMultipleOf90Degrees(0)).toBe(true);
    expect(isMultipleOf90Degrees(Math.PI / 2)).toBe(true);
    expect(isMultipleOf90Degrees(-Math.PI)).toBe(true);
    expect(isMultipleOf90Degrees(6 * ROTATION_SNAP_STEP_RAD)).toBe(true);
    expect(isMultipleOf90Degrees(ROTATION_SNAP_STEP_RAD)).toBe(false);
  });

  it('decides rotation handle availability and selection frames for single, linear, unknown, and multi selections', () => {
    const registry = makeRegistry();
    const rect = rectangleElement.createDefault({ id: 'r1', x: 10, y: 20, width: 100, height: 60 });
    const line2: LineElement = lineElement.createDefault({
      id: 'l2',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [80, 20]
      ]
    });
    const arrow3Curved: ArrowElement = arrowElement.createDefault({
      id: 'a3',
      x: 0,
      y: 0,
      pathType: 'curved',
      points: [
        [0, 0],
        [40, 30],
        [80, 0]
      ]
    });
    const line4Sharp: LineElement = lineElement.createDefault({
      id: 'l4',
      x: 0,
      y: 0,
      pathType: 'sharp',
      points: [
        [0, 0],
        [30, 20],
        [60, -10],
        [90, 10]
      ]
    });
    const elbow2: ArrowElement = arrowElement.createDefault({
      id: 'ae2',
      x: 0,
      y: 0,
      pathType: 'elbow',
      points: [
        [0, 0],
        [80, 40]
      ]
    });
    const elbow3: ArrowElement = arrowElement.createDefault({
      id: 'ae3',
      x: 0,
      y: 0,
      pathType: 'elbow',
      points: [
        [0, 0],
        [40, 10],
        [80, 40]
      ]
    });
    const unknown: UnknownElement = {
      id: 'u1',
      type: 'sticky',
      x: 10,
      y: 10,
      width: 50,
      height: 50
    };

    expect(canRotateSelection([], registry)).toBe(false);
    expect(canRotateSelection([rect], registry)).toBe(true);
    expect(canRotateSelection([line2], registry)).toBe(false);
    expect(canRotateSelection([arrow3Curved], registry)).toBe(true);
    expect(canRotateSelection([line4Sharp], registry)).toBe(true);
    expect(canRotateSelection([elbow2], registry)).toBe(false);
    expect(canRotateSelection([elbow3], registry)).toBe(false);
    expect(canRotateSelection([unknown], registry)).toBe(false);
    expect(canRotateSelection([rect, unknown], registry)).toBe(false);
    expect(canRotateSelection([line2, elbow2], registry)).toBe(true);

    const singleFrame = getSelectionRotationFrame([{ ...rect, angle: 0.5 }], registry);
    expect(singleFrame).toEqual({
      bounds: { x: 10, y: 20, width: 100, height: 60 },
      angle: 0.5
    });

    const multiFrame = getSelectionRotationFrame([rect, line2], registry);
    expect(multiFrame).toEqual({
      bounds: { x: 0, y: 0, width: 110, height: 80 },
      angle: 0
    });
    expect(getSelectionRotationFrame([unknown], registry)).toBeUndefined();
  });

  it('snaps absolute angle for a single box element and delta otherwise when Shift is held', () => {
    const center = { x: 100, y: 100 };
    const startPointerAngle = -Math.PI / 2;
    // Drag +10 deg clockwise from top (pointer at -80 deg)
    const dragRad = (10 * Math.PI) / 180;
    const currentPoint = {
      x: center.x + Math.cos(startPointerAngle + dragRad) * 50,
      y: center.y + Math.sin(startPointerAngle + dragRad) * 50
    };

    // Single box starting at 7 deg + 10 deg = 17 deg -> snaps to 15 deg (delta = +8 deg)
    const startAngle7 = (7 * Math.PI) / 180;
    const singleDelta = computeRotationDelta({
      center,
      startPointerAngle,
      currentPoint,
      snap: true,
      singleBoxAngle: startAngle7
    });
    expect(startAngle7 + singleDelta).toBeCloseTo((15 * Math.PI) / 180, 6);

    // Group/linear: +10 deg delta snaps to +15 deg delta
    const groupDelta = computeRotationDelta({
      center,
      startPointerAngle,
      currentPoint,
      snap: true
    });
    expect(groupDelta).toBeCloseTo((15 * Math.PI) / 180, 6);
  });

  it('rotates box elements, linear elements with bends, and elbow lines per 90-degree rule', () => {
    const registry = makeRegistry();
    const center = { x: 100, y: 100 };

    // Box elements: triangle, diamond, ellipse, draw, text rotate around center and keep normalized [0, 2π)
    const shapes = [
      rectangleElement.createDefault({ id: 'r1', x: 140, y: 80, width: 40, height: 40 }),
      diamondElement.createDefault({ id: 'd1', x: 140, y: 80, width: 40, height: 40 }),
      ellipseElement.createDefault({ id: 'e1', x: 140, y: 80, width: 40, height: 40 }),
      triangleElement.createDefault({ id: 'tr1', x: 140, y: 80, width: 40, height: 40 }),
      drawElement.createDefault({
        id: 'dr1',
        x: 140,
        y: 80,
        points: [
          [0, 0],
          [40, 40]
        ]
      }),
      textElement.createDefault({ id: 't1', x: 140, y: 80, width: 40, height: 40, text: 'Hi' })
    ];
    for (const shape of shapes) {
      const rotated = rotateElementAroundCenter(
        shape,
        registry.get(shape.type),
        center,
        Math.PI / 2,
        new Set([shape.id])
      );
      // Old center (160, 100) rotated +90deg around (100, 100) -> (100, 160)
      expect(
        boundsCenter({ x: rotated.x, y: rotated.y, width: rotated.width, height: rotated.height }).x
      ).toBeCloseTo(100, 6);
      expect(
        boundsCenter({ x: rotated.x, y: rotated.y, width: rotated.width, height: rotated.height }).y
      ).toBeCloseTo(160, 6);
      expect(rotated.angle).toBeCloseTo(Math.PI / 2, 6);
    }

    // 3-point curved line rotates all points including bend and keeps angle = 0
    const curved: LineElement = lineElement.createDefault({
      id: 'lc',
      x: 100,
      y: 100,
      pathType: 'curved',
      points: [
        [0, 0],
        [20, -30],
        [60, 0]
      ]
    });
    const rotCurved = rotateElementAroundCenter(
      curved,
      lineElement,
      center,
      Math.PI / 2,
      new Set(['lc'])
    ) as LineElement;
    expect(rotCurved.angle).toBe(0);
    expect(rotCurved.points).toHaveLength(3);
    // Start (100,100) -> (100,100); bend (120,70) -> (130,120); end (160,100) -> (100,160)
    const worldPts = rotCurved.points.map(([px, py]) => [rotCurved.x + px, rotCurved.y + py]);
    expect(worldPts[0][0]).toBeCloseTo(100, 6);
    expect(worldPts[0][1]).toBeCloseTo(100, 6);
    expect(worldPts[1][0]).toBeCloseTo(130, 6);
    expect(worldPts[1][1]).toBeCloseTo(120, 6);
    expect(worldPts[2][0]).toBeCloseTo(100, 6);
    expect(worldPts[2][1]).toBeCloseTo(160, 6);

    // N-point elbow line: drops interior points on non-90deg rotation, preserves all rotated points on 90deg rotation
    const elbow4: LineElement = lineElement.createDefault({
      id: 'le4',
      x: 100,
      y: 100,
      pathType: 'elbow',
      points: [
        [0, 0],
        [40, 0],
        [40, 20],
        [60, 20]
      ]
    });
    const elbow45 = rotateElementAroundCenter(
      elbow4,
      lineElement,
      center,
      Math.PI / 4,
      new Set(['le4'])
    ) as LineElement;
    expect(elbow45.points).toHaveLength(2);
    expect(elbow45.angle).toBe(0);

    const elbow90 = rotateElementAroundCenter(
      elbow4,
      lineElement,
      center,
      Math.PI / 2,
      new Set(['le4'])
    ) as LineElement;
    expect(elbow90.points).toHaveLength(4);
    expect(elbow90.points.map(([px, py]) => [elbow90.x + px, elbow90.y + py])).toEqual([
      [100, 100],
      [100, 140],
      [80, 140],
      [80, 160]
    ]);
  });

  it('rotates bound shape labels, updates external bound arrows with refreshed axis, unbinds unselected targets, and resolves co-selected arrow+shape once', () => {
    const registry = makeRegistry();
    const env = createMockMeasureEnv();

    const r1: RectangleElement = {
      ...rectangleElement.createDefault({
        id: 'r1',
        x: 0,
        y: 0,
        width: 100,
        height: 40,
        style: { ...DEFAULT_ELEMENT_STYLE, corners: 'sharp' }
      })
    };
    const r2: RectangleElement = rectangleElement.createDefault({
      id: 'r2',
      x: 300,
      y: 0,
      width: 100,
      height: 40
    });
    const shapeLabel: TextElement = {
      ...textElement.createDefault({
        id: 'lbl1',
        x: 8,
        y: 8,
        width: 84,
        height: 24,
        text: 'Box 1',
        containerId: 'r1'
      })
    };

    const startPt1 = resolveBindingPoint(r1, rectangleElement, {
      elementId: 'r1',
      anchor: [1, 0.5],
      mode: 'orbit',
      axis: 'horizontal'
    });
    const endPt2 = resolveBindingPoint(r2, rectangleElement, {
      elementId: 'r2',
      anchor: [0, 0.5],
      mode: 'orbit',
      axis: 'horizontal'
    });
    const externalElbow: ArrowElement = arrowElement.createDefault({
      id: 'a-ext',
      x: startPt1.x,
      y: startPt1.y,
      pathType: 'elbow',
      points: [
        [0, 0],
        [endPt2.x - startPt1.x, endPt2.y - startPt1.y]
      ],
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
    });

    const coSelectedArrow: ArrowElement = arrowElement.createDefault({
      id: 'a-co',
      x: startPt1.x,
      y: startPt1.y,
      points: [
        [0, 0],
        [endPt2.x - startPt1.x, endPt2.y - startPt1.y]
      ],
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
    });
    const arrowLabel: TextElement = textElement.createDefault({
      id: 'albl',
      x: 190,
      y: 10,
      width: 40,
      height: 20,
      text: 'Link',
      containerId: 'a-co',
      labelPosition: 0.5
    });

    // Rotate [r1, a-co] around r1's center (50, 20) by +90 deg.
    // r2 is NOT selected, so a-co loses endBinding to r2, keeps startBinding to r1, and a-ext follows r1 with refreshed axis!
    const updates = buildRotatedSelectionElements({
      allElements: [r1, shapeLabel, r2, externalElbow, coSelectedArrow, arrowLabel],
      primaryIds: new Set(['r1', 'a-co']),
      center: { x: 50, y: 20 },
      delta: Math.PI / 2,
      registry,
      env
    });

    const rotR1 = updates.get('r1') as RectangleElement;
    expect(rotR1.angle).toBeCloseTo(Math.PI / 2, 6);

    const rotLabel = updates.get('lbl1') as TextElement;
    expect(rotLabel.angle).toBeCloseTo(Math.PI / 2, 6);
    expect(
      boundsCenter({ x: rotLabel.x, y: rotLabel.y, width: rotLabel.width, height: rotLabel.height })
    ).toEqual({
      x: 50,
      y: 20
    });

    const extAfter = updates.get('a-ext') as ArrowElement;
    // r1 right edge (100, 20) rotated +90deg around (50, 20) -> bottom edge (50, 70) + 6px gap = (50, 76)
    expect(extAfter.x + extAfter.points[0][0]).toBeCloseTo(50, 5);
    expect(extAfter.y + extAfter.points[0][1]).toBeCloseTo(76, 5);
    expect(extAfter.startBinding?.axis).toBe('vertical');
    expect(extAfter.endBinding?.axis).toBe('horizontal');

    const coAfter = updates.get('a-co') as ArrowElement;
    expect(coAfter.startBinding?.elementId).toBe('r1');
    expect(coAfter.startBinding?.axis).toBe('vertical');
    expect(coAfter.endBinding).toBeUndefined();
    expect(coAfter.x + coAfter.points[0][0]).toBeCloseTo(50, 5);
    expect(coAfter.y + coAfter.points[0][1]).toBeCloseTo(76, 5);
    // Unbound end (294, 20) rotated +90deg around (50, 20) -> (50, 264)
    expect(coAfter.x + coAfter.points[1][0]).toBeCloseTo(50, 5);
    expect(coAfter.y + coAfter.points[1][1]).toBeCloseTo(264, 5);

    const alblAfter = updates.get('albl') as TextElement;
    expect(alblAfter.angle).toBe(0);
    expect(alblAfter.x + alblAfter.width / 2).toBeCloseTo(50, 4);
    expect(alblAfter.y + alblAfter.height / 2).toBeCloseTo(170, 4);
  });
});
