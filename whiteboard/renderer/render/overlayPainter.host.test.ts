import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  STROKE_COLOR_IDS,
  type ArrowElement,
  type FillColorId,
  type RectangleElement,
  type StrokeColorId
} from '@ext/whiteboard/shared/format';
import { parseArrowElement, parseRectangleElement } from '@ext/whiteboard/shared/parse';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { paintOverlayCanvas } from './overlayPainter';
import type { WhiteboardPalette } from './theme';

function createStubPalette(): WhiteboardPalette {
  const stroke = {} as Record<StrokeColorId, string>;
  const fill = { transparent: 'transparent' } as Record<FillColorId, string>;
  for (const id of STROKE_COLOR_IDS) {
    stroke[id] = `stroke-${id}`;
    fill[id] = `fill-${id}`;
  }
  return {
    theme: 'dark-dimmed',
    canvasBg: 'bg-canvas',
    selection: 'sel-stroke',
    selectionFill: 'sel-fill',
    snapGuide: 'snap-color',
    stroke,
    fill
  };
}

function createRecordingOverlayCtx() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const ctx = {
    globalAlpha: 1,
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    setTransform: vi.fn((...args: unknown[]) => calls.push({ method: 'setTransform', args })),
    clearRect: vi.fn((...args: unknown[]) => calls.push({ method: 'clearRect', args })),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn((...args: unknown[]) => calls.push({ method: 'rect', args })),
    arc: vi.fn((...args: unknown[]) => calls.push({ method: 'arc', args })),
    moveTo: vi.fn((...args: unknown[]) => calls.push({ method: 'moveTo', args })),
    lineTo: vi.fn((...args: unknown[]) => calls.push({ method: 'lineTo', args })),
    setLineDash: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    closePath: vi.fn()
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const fakeRectDef: ElementDefinition<RectangleElement> = {
  type: 'rectangle',
  capabilities: { styles: ['stroke'], bindable: true, labelable: true, handles: 'box' },
  createDefault: input => ({
    id: input.id,
    type: 'rectangle',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 60,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  }),
  parse: parseRectangleElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: () => false,
  resize: el => el,
  draw: () => []
};

const fakeArrowDef: ElementDefinition<ArrowElement> = {
  type: 'arrow',
  capabilities: { styles: ['stroke'], bindable: false, labelable: true, handles: 'endpoints' },
  createDefault: input => ({
    id: input.id,
    type: 'arrow',
    x: input.x,
    y: input.y,
    width: input.width ?? 80,
    height: input.height ?? 20,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    points: [
      [0, 0],
      [input.width ?? 80, input.height ?? 20]
    ],
    startHead: 'none',
    endHead: 'arrow'
  }),
  parse: parseArrowElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: () => false,
  resize: el => el,
  draw: () => []
};

describe('paintOverlayCanvas', () => {
  it('paints box handles for box elements and endpoint handles for endpoint elements', () => {
    const registry = createElementRegistry();
    registry.register(fakeRectDef);
    registry.register(fakeArrowDef);

    const rect = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 20, width: 100, height: 60 });
    const boxCtx = createRecordingOverlayCtx();
    paintOverlayCanvas(boxCtx.ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [rect],
      marquee: { x: 0, y: 0, width: 50, height: 50 },
      snapGuides: [{ axis: 'x', position: 10, start: 0, end: 200 }]
    });

    // 1 selection rect + 8 handles + 1 marquee rect = 10 rects
    expect(boxCtx.calls.filter(c => c.method === 'rect')).toHaveLength(10);
    expect(boxCtx.calls.some(c => c.method === 'moveTo' && c.args[0] === 10)).toBe(true);

    // Endpoint handles (2) + middle handle (1) use circles (arc), not 8 box handles
    const arrow = fakeArrowDef.createDefault({ id: 'a1', x: 10, y: 20, width: 80, height: 20 });
    const endCtx = createRecordingOverlayCtx();
    paintOverlayCanvas(endCtx.ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [arrow]
    });

    const arcs = endCtx.calls.filter(c => c.method === 'arc');
    expect(arcs).toHaveLength(3);
    expect(arcs[2].args[2]).toBeLessThan(arcs[0].args[2] as number);
    expect(endCtx.calls.filter(c => c.method === 'rect')).toHaveLength(0);

    // Linear elements with >3 points show rotation handle, 2 end handles (4px), interior point handles (4px),
    // and visible middle handles (3.5px, omitting segments shorter than 24 screen px).
    const multiPointArrow: ArrowElement = {
      ...arrow,
      points: [
        [0, 0],
        [20, 10],
        [50, 0],
        [80, 20]
      ]
    };
    const multiCtx = createRecordingOverlayCtx();
    paintOverlayCanvas(multiCtx.ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [multiPointArrow]
    });
    const multiArcs = multiCtx.calls.filter(c => c.method === 'arc');
    expect(multiArcs).toHaveLength(7);
    expect(multiArcs.slice(1, 5).every(c => c.args[2] === 4)).toBe(true);
    expect(multiArcs.slice(5).every(c => c.args[2] === 3.5)).toBe(true);
    expect(multiCtx.calls.filter(c => c.method === 'rect')).toHaveLength(1);
  });

  it('draws 6px square handles, 4px endpoint handles, 20px rotation handle, hides cramped side handles, and omits rotation handle on straight/elbow/unknown selections', () => {
    const registry = createElementRegistry();
    registry.register(fakeRectDef);
    registry.register(fakeArrowDef);

    // 1. Small box (16x16 at zoom 1): hides n/s/e/w -> 1 selection rect + 4 corner rects = 5 rects, 6px size + 1 rotation circle
    const tiny = fakeRectDef.createDefault({ id: 'tiny', x: 50, y: 50, width: 16, height: 16 });
    const tinyCtx = createRecordingOverlayCtx();
    paintOverlayCanvas(tinyCtx.ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [tiny]
    });
    const tinyRects = tinyCtx.calls.filter(c => c.method === 'rect');
    expect(tinyRects).toHaveLength(5);
    expect(tinyRects[1].args[2]).toBe(6);
    expect(tinyRects[1].args[3]).toBe(6);
    const tinyArcs = tinyCtx.calls.filter(c => c.method === 'arc');
    expect(tinyArcs).toHaveLength(1);
    expect(tinyArcs[0].args[0]).toBeCloseTo(58, 5);
    expect(tinyArcs[0].args[1]).toBeCloseTo(30, 5);
    expect(tinyArcs[0].args[2]).toBe(4);

    // 2. Endpoint radius is 4px; elbow 4-pt arrow has no rotation handle and no corner handles (2 endpoints + 3 segment middle handles = 5 arcs)
    const elbow4: ArrowElement = {
      ...fakeArrowDef.createDefault({ id: 'ae', x: 10, y: 20, width: 80, height: 40 }),
      pathType: 'elbow',
      points: [
        [0, 0],
        [40, 0],
        [40, 40],
        [80, 40]
      ]
    };
    const elbowCtx = createRecordingOverlayCtx();
    paintOverlayCanvas(elbowCtx.ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [elbow4]
    });
    const elbowArcs = elbowCtx.calls.filter(c => c.method === 'arc');
    expect(elbowArcs).toHaveLength(5);
    expect(elbowArcs[0].args[2]).toBe(4);
    expect(elbowArcs[1].args[2]).toBe(4);
    expect(elbowArcs.slice(2).every(c => c.args[2] === 3.5)).toBe(true);
    expect(elbowCtx.calls.filter(c => c.method === 'rect')).toHaveLength(0);

    // 3. Multi-selection with an unknown element omits rotation handle
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 10, width: 40, height: 40 });
    const unknown = { id: 'u1', type: 'sticky', x: 100, y: 10, width: 40, height: 40 };
    const mixedCtx = createRecordingOverlayCtx();
    paintOverlayCanvas(mixedCtx.ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [r1, unknown]
    });
    expect(mixedCtx.calls.filter(c => c.method === 'arc')).toHaveLength(0);

    // 4. Multi-selection of known elements draws rotated frozen rotationFrame when active
    const r2 = fakeRectDef.createDefault({ id: 'r2', x: 100, y: 10, width: 40, height: 40 });
    const multiKnownCtx = createRecordingOverlayCtx();
    paintOverlayCanvas(multiKnownCtx.ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [r1, r2],
      rotationFrame: { bounds: { x: 10, y: 10, width: 130, height: 40 }, angle: Math.PI / 2 }
    });
    const multiArcs = multiKnownCtx.calls.filter(c => c.method === 'arc');
    expect(multiArcs).toHaveLength(1);
    // Frame center (75, 30), top mid (75, 10) rotated +90deg -> (95, 30), handle 20px right -> (115, 30)
    expect(multiArcs[0].args[0]).toBeCloseTo(115, 4);
    expect(multiArcs[0].args[1]).toBeCloseTo(30, 4);
  });

  it('draws selection outline and handles from unrotated box for rotated elements', () => {
    const registry = createElementRegistry();
    registry.register({
      ...fakeRectDef,
      // Simulate element bounds() returning rotated AABB larger than unrotated box
      bounds: el =>
        el.angle === 0
          ? { x: el.x, y: el.y, width: el.width, height: el.height }
          : { x: el.x - 10, y: el.y - 10, width: el.width + 20, height: el.height + 20 }
    });

    const rotated = {
      ...fakeRectDef.createDefault({ id: 'r-rot', x: 100, y: 100, width: 80, height: 40 }),
      angle: Math.PI / 2
    };
    const { ctx, calls } = createRecordingOverlayCtx();
    paintOverlayCanvas(ctx, {
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      mode: 'edit',
      palette: createStubPalette(),
      selectedElements: [rotated]
    });

    // Selection outline uses 4 corner path segments + 8 box handles around rotated corners (center 140,120 -> x in [120, 160], y in [80, 160])
    const moveTos = calls.filter(c => c.method === 'moveTo');
    expect(moveTos.length).toBeGreaterThanOrEqual(1);
    expect(moveTos[0].args[0]).toBeCloseTo(160, 4);
    expect(moveTos[0].args[1]).toBeCloseTo(80, 4);
    expect(calls.filter(c => c.method === 'rect')).toHaveLength(8);
  });
});
