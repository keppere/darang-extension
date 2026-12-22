// @vitest-environment happy-dom
import { RoughGenerator } from 'roughjs/bin/generator';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  STROKE_COLOR_IDS,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type FillColorId,
  type RectangleElement,
  type StrokeColorId,
  type UnknownElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { parseRectangleElement } from '@ext/whiteboard/shared/parse';
import type { DrawOp, RoughDrawable } from '@ext/whiteboard/renderer/core/drawOps';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { createDrawCache } from './drawCache';
import { paintDrawOps, paintSceneCanvas } from './painter';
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

function createRecordingCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  calls: Array<{ method: string; args: unknown[] }>;
  props: {
    strokeStyles: string[];
    fillStyles: string[];
    fonts: string[];
    lineDashes: number[][];
  };
} {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const props = {
    strokeStyles: [] as string[],
    fillStyles: [] as string[],
    fonts: [] as string[],
    lineDashes: [] as number[][]
  };

  let currentStroke = '';
  let currentFill = '';
  let currentFont = '';

  const stub = {
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textBaseline: 'alphabetic',
    textAlign: 'left',
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: string) {
      currentStroke = v;
      props.strokeStyles.push(v);
    },
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(v: string) {
      currentFill = v;
      props.fillStyles.push(v);
    },
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
      props.fonts.push(v);
    },
    save: vi.fn(() => calls.push({ method: 'save', args: [] })),
    restore: vi.fn(() => calls.push({ method: 'restore', args: [] })),
    setTransform: vi.fn((...args: unknown[]) => calls.push({ method: 'setTransform', args })),
    translate: vi.fn((...args: unknown[]) => calls.push({ method: 'translate', args })),
    scale: vi.fn((...args: unknown[]) => calls.push({ method: 'scale', args })),
    rotate: vi.fn((...args: unknown[]) => calls.push({ method: 'rotate', args })),
    clearRect: vi.fn((...args: unknown[]) => calls.push({ method: 'clearRect', args })),
    fillRect: vi.fn((...args: unknown[]) => calls.push({ method: 'fillRect', args })),
    beginPath: vi.fn(() => calls.push({ method: 'beginPath', args: [] })),
    closePath: vi.fn(() => calls.push({ method: 'closePath', args: [] })),
    moveTo: vi.fn((...args: unknown[]) => calls.push({ method: 'moveTo', args })),
    lineTo: vi.fn((...args: unknown[]) => calls.push({ method: 'lineTo', args })),
    quadraticCurveTo: vi.fn((...args: unknown[]) =>
      calls.push({ method: 'quadraticCurveTo', args })
    ),
    bezierCurveTo: vi.fn((...args: unknown[]) => calls.push({ method: 'bezierCurveTo', args })),
    rect: vi.fn((...args: unknown[]) => calls.push({ method: 'rect', args })),
    arc: vi.fn((...args: unknown[]) => calls.push({ method: 'arc', args })),
    clip: vi.fn((...args: unknown[]) => calls.push({ method: 'clip', args })),
    fill: vi.fn((...args: unknown[]) => calls.push({ method: 'fill', args })),
    stroke: vi.fn(() => calls.push({ method: 'stroke', args: [] })),
    setLineDash: vi.fn((dash: number[]) => {
      props.lineDashes.push(dash);
      calls.push({ method: 'setLineDash', args: [dash] });
    }),
    fillText: vi.fn((...args: unknown[]) => calls.push({ method: 'fillText', args }))
  };

  return { ctx: stub as unknown as CanvasRenderingContext2D, calls, props };
}

describe('paintDrawOps', () => {
  it('paints path, contour, rough (including roughjs drawable), clip and text DrawOps', () => {
    const palette = createStubPalette();
    const { ctx, calls, props } = createRecordingCanvasContext();

    const gen = new RoughGenerator();
    const roughDrawable = gen.rectangle(0, 0, 80, 40, {
      seed: 12,
      roughness: 1,
      fill: 'placeholder',
      fillStyle: 'hachure'
    }) as unknown as RoughDrawable;

    const ops: DrawOp[] = [
      {
        kind: 'path',
        commands: [
          { cmd: 'M', x: 0, y: 0 },
          { cmd: 'L', x: 50, y: 0 },
          { cmd: 'Q', cx: 60, cy: 10, x: 50, y: 20 },
          { cmd: 'C', c1x: 40, c1y: 30, c2x: 10, c2y: 30, x: 0, y: 20 },
          { cmd: 'Z' }
        ],
        stroke: 'blue',
        fill: 'yellow',
        strokeWidth: 2,
        strokeStyle: 'dashed'
      },
      {
        kind: 'contour',
        points: [
          [0, 0],
          [10, 5],
          [20, 0]
        ],
        color: 'green'
      },
      {
        kind: 'rough',
        drawable: roughDrawable,
        stroke: 'red',
        fill: 'blue',
        strokeWidth: 2,
        strokeStyle: 'dotted'
      },
      {
        kind: 'clip',
        mode: 'exclude',
        rect: { x: 10, y: 10, width: 20, height: 12 },
        radius: 4,
        ops: [
          {
            kind: 'text',
            text: 'Line 1\nLine 2',
            bounds: { x: 0, y: 0, width: 100, height: 60 },
            color: 'purple',
            font: 'hand',
            fontSize: 16,
            lineHeight: 1.25,
            align: 'center',
            verticalAlign: 'middle'
          }
        ]
      }
    ];

    paintDrawOps(ctx, ops, palette);

    expect(props.strokeStyles).toContain('stroke-blue');
    expect(props.fillStyles).toContain('fill-yellow');
    expect(props.fillStyles).toContain('stroke-green');
    expect(props.strokeStyles).toContain('stroke-red');
    expect(props.fillStyles).toContain('stroke-purple');

    expect(calls.some(c => c.method === 'bezierCurveTo')).toBe(true);
    expect(calls.some(c => c.method === 'quadraticCurveTo')).toBe(true);
    expect(calls.some(c => c.method === 'clip' && c.args[0] === 'evenodd')).toBe(true);
    expect(calls.filter(c => c.method === 'fillText').map(c => c.args[0])).toEqual([
      'Line 1',
      'Line 2'
    ]);
  });
});

describe('paintSceneCanvas', () => {
  const makeFakeRectDef = (onDraw?: (id: string) => void): ElementDefinition<RectangleElement> => ({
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
    draw: el => {
      onDraw?.(el.id);
      return [
        {
          kind: 'path',
          commands: [
            { cmd: 'M', x: 0, y: 0 },
            { cmd: 'L', x: el.width, y: el.height }
          ],
          stroke: el.style.stroke
        }
      ];
    }
  });

  it('culls off-screen elements, renders drafts in layer order, and paints unknown placeholder', () => {
    const drawnOrder: string[] = [];
    const registry = createElementRegistry();
    registry.register(makeFakeRectDef(id => drawnOrder.push(id)));

    const el1: RectangleElement = {
      id: 'el-1',
      type: 'rectangle',
      x: 10,
      y: 10,
      width: 50,
      height: 50,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE
    };
    const el2: RectangleElement = {
      ...el1,
      id: 'el-2',
      x: 30,
      y: 30
    };
    const offscreen: RectangleElement = {
      ...el1,
      id: 'el-offscreen',
      x: 5000,
      y: 5000
    };
    const unknown: UnknownElement = {
      id: 'unknown-1',
      type: 'future-shape',
      x: 100,
      y: 100,
      width: 120,
      height: 40
    };

    const scene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [el1, el2, offscreen, unknown]
    };

    const { ctx, calls } = createRecordingCanvasContext();
    const draft1: RectangleElement = { ...el1, x: 15 };
    paintSceneCanvas(ctx, {
      scene,
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      dpr: 2,
      palette: createStubPalette(),
      drawCache: createDrawCache(),
      drafts: new Map([['el-1', draft1]])
    });

    // Draft el-1 still paints before el-2 in true layer order; offscreen is culled
    expect(drawnOrder).toEqual(['el-1', 'el-2']);
    // DPR transform applied
    expect(calls.some(c => c.method === 'setTransform' && c.args[0] === 2 && c.args[3] === 2)).toBe(
      true
    );
    // Unknown element placeholder drawn
    expect(calls.some(c => c.method === 'fillText' && c.args[0] === 'Unsupported element')).toBe(
      true
    );
  });

  it('does not cull UnknownElement with non-numeric strokeWidth, unrotates rotated container label boxes, and clips beyond 100k', () => {
    const receivedLabelBoxes: Array<{ id: string; labelBox?: unknown }> = [];
    const registry = createElementRegistry();
    registry.register({
      ...makeFakeRectDef(),
      draw: (el, drawCtx) => {
        receivedLabelBoxes.push({ id: el.id, labelBox: drawCtx.labelBox });
        return [];
      }
    });
    registry.register({
      type: 'text',
      capabilities: { styles: ['stroke'], bindable: false, labelable: false, handles: 'box' },
      createDefault: input => ({
        id: input.id,
        type: 'text',
        x: input.x,
        y: input.y,
        width: input.width ?? 40,
        height: input.height ?? 20,
        angle: 0,
        seed: 1,
        groupIds: [],
        style: DEFAULT_ELEMENT_STYLE,
        text: 'Label',
        font: 'normal',
        fontSize: 16,
        align: 'center',
        verticalAlign: 'middle'
      }),
      parse: () => null,
      bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
      hitTest: () => false,
      resize: el => el,
      draw: () => []
    });

    const unknownWithBadStroke: UnknownElement = {
      id: 'unknown-bad-stroke',
      type: 'future-shape',
      x: 100,
      y: 100,
      width: 120,
      height: 40,
      style: { strokeWidth: 'thick' }
    };
    const rotatedRect: RectangleElement = {
      id: 'rot-rect',
      type: 'rectangle',
      x: 50,
      y: 50,
      width: 100,
      height: 60,
      angle: Math.PI / 2,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE
    };
    const boundLabel = {
      id: 'lbl-1',
      type: 'text' as const,
      x: 80,
      y: 70,
      width: 40,
      height: 20,
      angle: Math.PI / 2,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE,
      text: 'Hi',
      font: 'normal' as const,
      fontSize: 16,
      align: 'center' as const,
      verticalAlign: 'middle' as const,
      containerId: 'rot-rect'
    };

    const { ctx, calls } = createRecordingCanvasContext();
    paintSceneCanvas(ctx, {
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [unknownWithBadStroke, rotatedRect, boundLabel]
      },
      elements: registry,
      measureEnv: createMockMeasureEnv(),
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 400, height: 300 },
      palette: createStubPalette()
    });

    expect(calls.some(c => c.method === 'fillText' && c.args[0] === 'Unsupported element')).toBe(
      true
    );
    // Rotated container unrotates centered label back to container-local (30, 20, 40, 20)
    const rotEntry = receivedLabelBoxes.find(entry => entry.id === 'rot-rect');
    expect(rotEntry?.labelBox).toEqual({
      x: expect.closeTo(30, 4),
      y: expect.closeTo(20, 4),
      width: 40,
      height: 20
    });

    // Exclude clip beyond 100k anchors around op.rect instead of fixed +-100_000
    const farClip = createRecordingCanvasContext();
    paintDrawOps(
      farClip.ctx,
      [
        {
          kind: 'clip',
          mode: 'exclude',
          rect: { x: 250_000, y: 10, width: 20, height: 20 },
          radius: 0,
          ops: []
        }
      ],
      createStubPalette()
    );
    expect(
      farClip.calls.some(
        c => c.method === 'rect' && (c.args[0] as number) < 0 && (c.args[2] as number) >= 2_000_000
      )
    ).toBe(true);
  });
});
