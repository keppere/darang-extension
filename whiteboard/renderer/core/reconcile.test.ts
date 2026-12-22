import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  createEmptyScene,
  type ArrowElement,
  type BaseElement,
  type DiamondElement,
  type RectangleElement,
  type TextElement,
  type UnknownElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { arrowElement } from '@ext/whiteboard/renderer/elements/arrow';
import { rectangleElement } from '@ext/whiteboard/renderer/elements/rectangle';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  boundsContainsPoint,
  boundsFromPoints,
  distanceToSegment,
  rotatedBounds,
  toWorldPoint
} from './geometry';
import { createReconciler } from './reconcile';
import { createMockMeasureEnv } from './testContext';

function makeRect(id: string, x: number, y: number, width = 120, height = 60): RectangleElement {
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

function makeDiamond(id: string, x: number, y: number, width = 120, height = 80): DiamondElement {
  return {
    id,
    type: 'diamond',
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

function makeArrow(
  id: string,
  points: Array<[number, number]>,
  startBinding?: ArrowElement['startBinding'],
  endBinding?: ArrowElement['endBinding']
): ArrowElement {
  const box = boundsFromPoints(points.map(([x, y]) => ({ x, y })));
  return {
    id,
    type: 'arrow',
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    angle: 0,
    seed: 2,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    points: points.map(([x, y]) => [x - box.x, y - box.y]),
    ...(startBinding ? { startBinding } : {}),
    ...(endBinding ? { endBinding } : {}),
    startHead: 'none',
    endHead: 'arrow'
  };
}

function makeLabel(
  id: string,
  containerId: string,
  text: string,
  overrides: Partial<TextElement> = {}
): TextElement {
  return {
    id,
    type: 'text',
    x: 0,
    y: 0,
    width: 80,
    height: 20,
    angle: 0,
    seed: 3,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    text,
    font: 'normal',
    fontSize: 16,
    lineHeight: 1.25,
    align: 'center',
    verticalAlign: 'middle',
    autoResize: true,
    containerId,
    ...overrides
  };
}

function makeFakeRegistry() {
  const registry = createElementRegistry();

  const rectDef: ElementDefinition<RectangleElement> = {
    type: 'rectangle',
    capabilities: {
      styles: ['stroke', 'fill'],
      bindable: true,
      labelable: true,
      handles: 'box'
    },
    createDefault: input => makeRect(input.id, input.x, input.y, input.width, input.height),
    parse: () => null,
    bounds: el => rotatedBounds({ x: el.x, y: el.y, width: el.width, height: el.height }, el.angle),
    hitTest: (el, pt, tolerance) => boundsContainsPoint(el, pt, tolerance),
    outline: el => ({
      kind: 'roundedRect',
      x: 0,
      y: 0,
      width: el.width,
      height: el.height,
      radius: 0
    }),
    textBox: el => ({
      x: 10,
      y: 10,
      width: Math.max(0, el.width - 20),
      height: Math.max(0, el.height - 20)
    }),
    resize: (el, change) => (change.kind === 'box' ? { ...el, ...change.bounds } : el),
    draw: () => []
  };

  const diamondDef: ElementDefinition<DiamondElement> = {
    type: 'diamond',
    capabilities: {
      styles: ['stroke', 'fill'],
      bindable: true,
      labelable: true,
      handles: 'box'
    },
    createDefault: input => makeDiamond(input.id, input.x, input.y, input.width, input.height),
    parse: () => null,
    bounds: el => rotatedBounds({ x: el.x, y: el.y, width: el.width, height: el.height }, el.angle),
    hitTest: (el, pt, tolerance) => boundsContainsPoint(el, pt, tolerance),
    outline: el => ({
      kind: 'polygon',
      points: [
        { x: el.width / 2, y: 0 },
        { x: el.width, y: el.height / 2 },
        { x: el.width / 2, y: el.height },
        { x: 0, y: el.height / 2 }
      ]
    }),
    textBox: el => ({
      x: el.width * 0.25,
      y: el.height * 0.25,
      width: el.width * 0.5,
      height: el.height * 0.5
    }),
    resize: (el, change) => (change.kind === 'box' ? { ...el, ...change.bounds } : el),
    draw: () => []
  };

  const arrowDef: ElementDefinition<ArrowElement> = {
    type: 'arrow',
    capabilities: {
      styles: ['stroke'],
      bindable: false,
      labelable: true,
      handles: 'endpoints'
    },
    createDefault: input =>
      makeArrow(input.id, [
        [input.x, input.y],
        [input.x + 100, input.y]
      ]),
    parse: () => null,
    bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
    hitTest: (el, pt, tolerance) => {
      const a = { x: el.x + el.points[0][0], y: el.y + el.points[0][1] };
      const b = {
        x: el.x + el.points[el.points.length - 1][0],
        y: el.y + el.points[el.points.length - 1][1]
      };
      return distanceToSegment(pt, a, b) <= tolerance;
    },
    resize: (el, change) => {
      if (change.kind !== 'endpoint') return el;
      const worldPts = el.points.map(([px, py]) => ({ x: el.x + px, y: el.y + py }));
      if (change.handle === 'start') {
        worldPts[0] = change.point;
      } else {
        worldPts[worldPts.length - 1] = change.point;
      }
      const box = boundsFromPoints(worldPts);
      return {
        ...el,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        points: worldPts.map(pt => [pt.x - box.x, pt.y - box.y]),
        ...(change.handle === 'start' ? { startBinding: change.binding } : {}),
        ...(change.handle === 'end' ? { endBinding: change.binding } : {})
      };
    },
    draw: () => []
  };

  const textDef: ElementDefinition<BaseElement> = {
    type: 'text',
    capabilities: {
      styles: ['stroke'],
      bindable: false,
      labelable: false,
      handles: 'box'
    },
    createDefault: input => makeLabel(input.id, '', input.text ?? '') as unknown as BaseElement,
    parse: () => null,
    bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
    hitTest: (el, pt, tolerance) => boundsContainsPoint(el, pt, tolerance),
    resize: (el, change) => (change.kind === 'box' ? { ...el, ...change.bounds } : el),
    draw: () => []
  };

  registry.register(rectDef);
  registry.register(diamondDef);
  registry.register(arrowDef);
  registry.register(textDef);
  return registry;
}

describe('createReconciler', () => {
  it('updates bound arrows when targets move or resize and unbinds deleted targets', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const reconcile = createReconciler({ elements: registry, env, bindingGap: 6 });

    const r1 = makeRect('r1', 0, 0, 100, 60);
    const r2 = makeRect('r2', 300, 0, 100, 60);
    const arrow = makeArrow(
      'a1',
      [
        [106, 30],
        [294, 30]
      ],
      { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' },
      { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit' }
    );

    const prev: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [r1, r2, arrow]
    };

    // Move r1 right and down
    const movedR1 = { ...r1, x: 50, y: 40 };
    const nextMoved: WhiteboardScene = {
      ...prev,
      elements: [movedR1, r2, arrow]
    };
    const afterMove = reconcile(prev, nextMoved);
    const movedArrow = afterMove.elements.find(e => e.id === 'a1') as ArrowElement;
    expect(movedArrow.x + movedArrow.points[0][0]).toBeCloseTo(156, 6);
    expect(movedArrow.y + movedArrow.points[0][1]).toBeCloseTo(70, 6);
    expect(movedArrow.x + movedArrow.points[1][0]).toBeCloseTo(294, 6);

    // Idempotent and returns exact same reference when nothing changes
    expect(reconcile(nextMoved, afterMove)).toBe(afterMove);
    expect(reconcile(afterMove, afterMove)).toBe(afterMove);

    // Deleting r2 unbinds endBinding while keeping coordinates intact
    const afterDelete = reconcile(afterMove, {
      ...afterMove,
      elements: [movedR1, movedArrow]
    });
    const unboundArrow = afterDelete.elements.find(e => e.id === 'a1') as ArrowElement;
    expect(unboundArrow.startBinding).toEqual(movedArrow.startBinding);
    expect(unboundArrow.endBinding).toBeUndefined();
    expect(unboundArrow.x + unboundArrow.points[1][0]).toBeCloseTo(294, 6);
  });

  it('deletes orphaned labels, grows container height, cascades to bound arrows and keeps layer order', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const reconcile = createReconciler({ elements: registry, env, bindingGap: 6 });

    const diamond = makeDiamond('d1', 0, 0, 100, 60); // textBox: x=25, y=15, w=50, h=30
    const label = makeLabel('l1', 'd1', 'One Two Three Four Five Six', {
      fontSize: 16,
      lineHeight: 1.25
    }); // linePx=20; width=50 fits 6 chars per line -> ~5 lines -> height=100!
    const arrow = makeArrow(
      'a1',
      [
        [50, 66],
        [50, 200]
      ],
      { elementId: 'd1', anchor: [0.5, 1], mode: 'orbit' }
    );
    const arrowLabel = makeLabel('al1', 'a1', 'flow', { labelPosition: 0.5 });
    const orphan = makeLabel('orphan', 'deleted-container', 'gone');

    // Put labels out of order before their containers
    const next: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [orphan, label, diamond, arrowLabel, arrow]
    };

    const res = reconcile(createEmptyScene(), next);
    // Orphan deleted, labels placed immediately above their containers
    expect(res.elements.map(e => e.id)).toEqual(['d1', 'l1', 'a1', 'al1']);

    const grownDiamond = res.elements[0] as DiamondElement;
    // Proportional diamond textBox height = 0.5 * height -> needs >= 2 * 100 = 200!
    expect(grownDiamond.height).toBeGreaterThanOrEqual(200);

    const updatedLabel = res.elements[1] as TextElement;
    expect(updatedLabel.x).toBeCloseTo(25, 6);
    expect(updatedLabel.width).toBeCloseTo(50, 6);
    expect(updatedLabel.height).toBeGreaterThanOrEqual(100);

    const updatedArrow = res.elements[2] as ArrowElement;
    expect(updatedArrow.y + updatedArrow.points[0][1]).toBeCloseTo(grownDiamond.height + 6, 5);

    const updatedArrowLabel = res.elements[3] as TextElement;
    const midY =
      (updatedArrow.y + updatedArrow.points[0][1] + (updatedArrow.y + updatedArrow.points[1][1])) /
      2;
    expect(updatedArrowLabel.y + updatedArrowLabel.height / 2).toBeCloseTo(midY, 5);

    // Strictly idempotent
    expect(reconcile(next, res)).toBe(res);
  });

  it('positions arrow labels by arc length along multi-point arrows and leaves unknown elements untouched', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const reconcile = createReconciler({ elements: registry, env });

    const arrow = makeArrow('a1', [
      [0, 0],
      [100, 0],
      [100, 100]
    ]);
    const label = makeLabel('l1', 'a1', 'Edge', {
      labelPosition: 0.75,
      fontSize: 16,
      lineHeight: 1.25
    });
    const unknown: UnknownElement = {
      id: 'u1',
      type: 'sticky-note',
      x: 400,
      y: 400,
      width: 120,
      height: 120
    };

    const scene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [unknown, arrow, label]
    };

    const res = reconcile(createEmptyScene(), scene);
    expect(res.elements[0]).toBe(unknown);
    const placedLabel = res.elements[2] as TextElement;
    // 0.75 of length 200 is 150 -> (100, 50)
    expect(placedLabel.x + placedLabel.width / 2).toBeCloseTo(100, 6);
    expect(placedLabel.y + placedLabel.height / 2).toBeCloseTo(50, 6);
  });

  it('reconciles 1,000 elements quickly without loops', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv();
    const reconcile = createReconciler({ elements: registry, env });

    const elements: Array<RectangleElement | ArrowElement | TextElement> = [];
    for (let i = 0; i < 500; i += 1) {
      const rect = makeRect(`r-${i}`, i * 150, 0, 100, 60);
      elements.push(rect);
      if (i > 0) {
        elements.push(
          makeArrow(
            `a-${i}`,
            [
              [(i - 1) * 150 + 106, 30],
              [i * 150 - 6, 30]
            ],
            { elementId: `r-${i - 1}`, anchor: [1, 0.5], mode: 'orbit' },
            { elementId: `r-${i}`, anchor: [0, 0.5], mode: 'orbit' }
          )
        );
      }
    }

    const prev: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements
    };
    const nextElements = [...elements];
    nextElements[0] = { ...nextElements[0], y: 40 };
    const next: WhiteboardScene = { ...prev, elements: nextElements };

    const start = performance.now();
    const res = reconcile(prev, next);
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(150);

    const updatedFirstArrow = res.elements.find(e => e.id === 'a-1') as ArrowElement;
    expect(updatedFirstArrow.y + updatedFirstArrow.points[0][1]).toBeCloseTo(70, 6);
    expect(reconcile(next, res)).toBe(res);
  });

  it('keeps stationary bound endpoint anchored when arrow and its other bound shape move together', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv();
    const reconcile = createReconciler({ elements: registry, env, bindingGap: 6 });

    const r1 = makeRect('r1', 0, 0, 100, 60);
    const r2 = makeRect('r2', 300, 0, 100, 60);
    const arrow = makeArrow(
      'a1',
      [
        [106, 30],
        [294, 30]
      ],
      { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' },
      { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit' }
    );

    const prev: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [r1, r2, arrow]
    };

    // Group/selection drag shifts both r1 and arrow by (+50, +50), while r2 stays put
    const next: WhiteboardScene = {
      ...prev,
      elements: [{ ...r1, x: 50, y: 50 }, r2, { ...arrow, x: arrow.x + 50, y: arrow.y + 50 }]
    };

    const res = reconcile(prev, next);
    const reconciledArrow = res.elements.find(e => e.id === 'a1') as ArrowElement;
    expect(reconciledArrow.x + reconciledArrow.points[0][0]).toBeCloseTo(156, 6);
    expect(reconciledArrow.y + reconciledArrow.points[0][1]).toBeCloseTo(80, 6);
    expect(reconciledArrow.x + reconciledArrow.points[1][0]).toBeCloseTo(294, 6);
    expect(reconciledArrow.y + reconciledArrow.points[1][1]).toBeCloseTo(30, 6);
    expect(reconciledArrow.endBinding?.elementId).toBe('r2');
    expect(reconcile(next, res)).toBe(res);
  });

  it('unwraps nested labels and non-labelable containers cleanly without losing text elements', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv();
    const reconcile = createReconciler({ elements: registry, env });

    const r1 = makeRect('r1', 0, 0, 120, 60);
    const l1 = makeLabel('l1', 'r1', 'Outer');
    const nested = makeLabel('l2', 'l1', 'Nested');
    const freeText: TextElement = {
      ...makeLabel('t1', '', 'Standalone'),
      containerId: undefined
    };
    const onTextLabel = makeLabel('l3', 't1', 'OnText');

    const scene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [r1, l1, nested, freeText, onTextLabel]
    };

    const res = reconcile(createEmptyScene(), scene);
    expect(res.elements.map(e => e.id)).toEqual(['r1', 'l1', 'l2', 't1', 'l3']);
    expect((res.elements.find(e => e.id === 'l2') as TextElement).containerId).toBeUndefined();
    expect((res.elements.find(e => e.id === 'l3') as TextElement).containerId).toBeUndefined();
    expect(reconcile(scene, res)).toBe(res);
  });

  it('tracks rotated bindable targets accurately when bounds() returns rotatedBounds', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv();
    const reconcile = createReconciler({ elements: registry, env, bindingGap: 6 });

    const rotatedRect: RectangleElement = {
      ...makeRect('rot', 0, 0, 100, 40),
      angle: Math.PI / 2,
      style: { ...DEFAULT_ELEMENT_STYLE, corners: 'sharp' }
    };
    const arrow = makeArrow(
      'a1',
      [
        [50, 76],
        [50, 180]
      ],
      { elementId: 'rot', anchor: [1, 0.5], mode: 'orbit' }
    );

    const prev: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [rotatedRect, arrow]
    };
    const next: WhiteboardScene = {
      ...prev,
      elements: [{ ...rotatedRect, x: 10 }, arrow]
    };

    const res = reconcile(prev, next);
    const updatedArrow = res.elements[1] as ArrowElement;
    // Rectangle rotated 90deg around (60, 20) puts right edge (100, 20) -> world (60, 70) + 6px gap = (60, 76)
    expect(updatedArrow.x + updatedArrow.points[0][0]).toBeCloseTo(60, 5);
    expect(updatedArrow.y + updatedArrow.points[0][1]).toBeCloseTo(76, 5);
    expect(updatedArrow.startBinding?.axis).toBe('vertical');
  });

  it('positions labels along curved and elbow routes and updates bent bound arrows cleanly', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const reconcile = createReconciler({ elements: registry, env, bindingGap: 6 });

    const r1 = makeRect('r1', 0, 0, 100, 60);
    const r2 = makeRect('r2', 300, 200, 100, 60);
    const bentCurved: ArrowElement = {
      ...makeArrow(
        'a-curved',
        [
          [106, 30],
          [200, 180],
          [294, 230]
        ],
        { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
        { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
      ),
      pathType: 'curved'
    };
    const labelCurved = makeLabel('lbl-c', 'a-curved', 'Curve', { labelPosition: 0.5 });

    const elbowArrow: ArrowElement = {
      ...makeArrow(
        'a-elbow',
        [
          [106, 30],
          [294, 230]
        ],
        { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
        { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
      ),
      pathType: 'elbow'
    };
    const labelElbow = makeLabel('lbl-e', 'a-elbow', 'Elbow', { labelPosition: 0.5 });

    const prev: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [r1, r2, bentCurved, labelCurved, elbowArrow, labelElbow]
    };

    // Move r1 down by 40px -> bentCurved keeps its bend at (200, 180), elbow label sits on vertical mid segment (200, 150)
    const next: WhiteboardScene = {
      ...prev,
      elements: [{ ...r1, y: 40 }, r2, bentCurved, labelCurved, elbowArrow, labelElbow]
    };
    const res = reconcile(prev, next);
    const movedCurved = res.elements.find(e => e.id === 'a-curved') as ArrowElement;
    expect(movedCurved.points).toHaveLength(3);
    expect(movedCurved.x + movedCurved.points[1][0]).toBeCloseTo(200, 5);
    expect(movedCurved.y + movedCurved.points[1][1]).toBeCloseTo(180, 5);

    const placedCurvedLbl = res.elements.find(e => e.id === 'lbl-c') as TextElement;
    expect(placedCurvedLbl.y + placedCurvedLbl.height / 2).toBeGreaterThan(150);

    const placedElbowLbl = res.elements.find(e => e.id === 'lbl-e') as TextElement;
    // Start at (106, 70), end at (294, 230) -> symmetric H-V-H midpoint is (200, 150)
    expect(placedElbowLbl.x + placedElbowLbl.width / 2).toBeCloseTo(200, 4);
    expect(placedElbowLbl.y + placedElbowLbl.height / 2).toBeCloseTo(150, 4);
  });

  it('keeps the top edge pinned when growing a rotated labelled container to fit text', () => {
    const registry = makeFakeRegistry();
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const reconcile = createReconciler({ elements: registry, env });

    const rotatedRect: RectangleElement = {
      ...makeRect('r-rot', 100, 100, 80, 40),
      angle: Math.PI / 2
    };
    const topMidBefore = toWorldPoint(
      { x: rotatedRect.width / 2, y: 0 },
      { x: rotatedRect.x, y: rotatedRect.y, width: rotatedRect.width, height: rotatedRect.height },
      rotatedRect.angle
    );
    const label = makeLabel('l-rot', 'r-rot', 'One Two Three Four Five Six Seven', {
      fontSize: 16,
      lineHeight: 1.25
    });

    const res = reconcile(createEmptyScene(), {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [rotatedRect, label]
    });

    const grown = res.elements[0] as RectangleElement;
    expect(grown.height).toBeGreaterThan(rotatedRect.height);
    const topMidAfter = toWorldPoint(
      { x: grown.width / 2, y: 0 },
      { x: grown.x, y: grown.y, width: grown.width, height: grown.height },
      grown.angle
    );
    expect(topMidAfter.x).toBeCloseTo(topMidBefore.x, 5);
    expect(topMidAfter.y).toBeCloseTo(topMidBefore.y, 5);

    const updatedLabel = res.elements[1] as TextElement;
    expect(updatedLabel.angle).toBeCloseTo(Math.PI / 2, 6);
  });

  it('updates arrow labels when an interior point moves inside the same bounding box and keeps N-point elbow routes right-angled on bound shape moves/rotations', () => {
    const registry = createElementRegistry();
    registry.register(rectangleElement);
    registry.register(arrowElement);
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const reconcile = createReconciler({ elements: registry, env, bindingGap: 6 });

    // 1. Interior point moves without changing arrow bounding box (0..200 x 0..100)
    const arrowBefore = arrowElement.createDefault({
      id: 'a-lbl',
      x: 0,
      y: 0,
      pathType: 'sharp',
      points: [
        [0, 0],
        [20, 100],
        [200, 100]
      ]
    });
    const labelBefore = makeLabel('lbl-interior', 'a-lbl', 'Tag', { labelPosition: 0.5 });
    const sceneBefore: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [arrowBefore, labelBefore]
    };
    const reconciledBefore = reconcile(createEmptyScene(), sceneBefore);
    const labelPosBefore = reconciledBefore.elements[1] as TextElement;

    const arrowMovedInterior = arrowElement.createDefault({
      id: 'a-lbl',
      x: 0,
      y: 0,
      pathType: 'sharp',
      points: [
        [0, 0],
        [180, 100],
        [200, 100]
      ]
    });
    expect(arrowMovedInterior.x).toBe(arrowBefore.x);
    expect(arrowMovedInterior.y).toBe(arrowBefore.y);
    expect(arrowMovedInterior.width).toBe(arrowBefore.width);
    expect(arrowMovedInterior.height).toBe(arrowBefore.height);

    const reconciledAfter = reconcile(reconciledBefore, {
      ...reconciledBefore,
      elements: [arrowMovedInterior, labelPosBefore]
    });
    const labelPosAfter = reconciledAfter.elements[1] as TextElement;
    // Moving corner from (20, 100) to (180, 100) shifts arc-length midpoint upward-right along the new diagonal!
    expect(labelPosAfter.x).toBeGreaterThan(labelPosBefore.x);
    expect(labelPosAfter.y).toBeLessThan(labelPosBefore.y);

    // 2. N-point elbow arrow bound to shapes keeps right-angled route and corners through move & 90deg rotation + repeated reconcile passes
    const r1 = rectangleElement.createDefault({ id: 'r1', x: 0, y: 100, width: 100, height: 60 });
    const r2 = rectangleElement.createDefault({ id: 'r2', x: 300, y: 100, width: 100, height: 60 });
    const elbowN = arrowElement.createDefault({
      id: 'a-elbow-n',
      x: 106,
      y: 60,
      pathType: 'elbow',
      points: [
        [0, 70], // (106, 130)
        [0, 0], // (106, 60)
        [100, 0], // (206, 60)
        [100, 120], // (206, 180)
        [188, 120], // (294, 180)
        [188, 70] // (294, 130)
      ],
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
    });
    const prevElbowScene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [r1, r2, elbowN]
    };

    // Move r1 right by 20 and down by 10 -> start moves to (126, 140); first piece stays vertical so corner (106, 60) becomes (126, 60), other corners intact!
    const movedR1 = { ...r1, x: 20, y: 110 };
    const nextMoveScene: WhiteboardScene = {
      ...prevElbowScene,
      elements: [movedR1, r2, elbowN]
    };
    const afterMove = reconcile(prevElbowScene, nextMoveScene);
    const movedElbow = afterMove.elements.find(e => e.id === 'a-elbow-n') as ArrowElement;
    expect(movedElbow.points.map(([px, py]) => [movedElbow.x + px, movedElbow.y + py])).toEqual([
      [126, 140],
      [126, 60],
      [206, 60],
      [206, 180],
      [294, 180],
      [294, 130]
    ]);
    // Idempotent across repeated reconcile passes
    expect(reconcile(nextMoveScene, afterMove)).toBe(afterMove);
    expect(reconcile(afterMove, afterMove)).toBe(afterMove);

    // Rotate r2 by 90 degrees -> end moves to bottom/top edge of rotated r2, last piece stays vertical, corners preserved
    const rotatedR2 = { ...r2, angle: Math.PI / 2 };
    const nextRotateScene: WhiteboardScene = {
      ...afterMove,
      elements: [movedR1, rotatedR2, movedElbow]
    };
    const afterRotate = reconcile(afterMove, nextRotateScene);
    const rotatedElbow = afterRotate.elements.find(e => e.id === 'a-elbow-n') as ArrowElement;
    expect(rotatedElbow.points).toHaveLength(6);
    expect(rotatedElbow.endBinding?.axis).toBe('vertical');
    // r2 center is (350, 130); anchor [0, 0.5] rotated +90deg -> top edge (350, 80) - 6px gap = (350, 74)
    expect(rotatedElbow.x + rotatedElbow.points[5][0]).toBeCloseTo(350, 4);
    expect(rotatedElbow.y + rotatedElbow.points[5][1]).toBeCloseTo(74, 4);
    expect(rotatedElbow.x + rotatedElbow.points[4][0]).toBeCloseTo(350, 4);
    expect(rotatedElbow.y + rotatedElbow.points[4][1]).toBeCloseTo(180, 4);
    expect(reconcile(nextRotateScene, afterRotate)).toBe(afterRotate);
  });
});
