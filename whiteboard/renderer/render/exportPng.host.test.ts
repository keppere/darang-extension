// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type TextElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { arrowElement } from '@ext/whiteboard/renderer/elements/arrow';
import { rectangleElement } from '@ext/whiteboard/renderer/elements/rectangle';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { textElement } from '@ext/whiteboard/renderer/elements/text';
import {
  MAX_EXPORT_CANVAS_DIMENSION,
  computeExportCanvasScale,
  computeExportSceneBounds,
  renderSceneToPngBlob
} from './exportPng';
import { resetHandwrittenFontStateForTest } from './font';
import { invalidateWhiteboardPaletteCache } from './theme';

afterEach(() => {
  invalidateWhiteboardPaletteCache();
  resetHandwrittenFontStateForTest();
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
});

function setupExportCanvasMocks() {
  const fillRectCalls: Array<{ args: unknown[]; fillStyle: string }> = [];
  const clipCalls: unknown[][] = [];
  const fillTextCalls: unknown[][] = [];
  let createdCanvas: { width: number; height: number } | undefined;

  let currentFill = '';
  const stubCtx = {
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    strokeStyle: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
    font: '',
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(val: string) {
      currentFill = val;
    },
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn((...args: unknown[]) => {
      fillRectCalls.push({ args, fillStyle: currentFill });
    }),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    rect: vi.fn(),
    arc: vi.fn(),
    clip: vi.fn((...args: unknown[]) => {
      clipCalls.push(args);
    }),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn((...args: unknown[]) => {
      fillTextCalls.push(args);
    }),
    measureText: (text: string) => ({ width: text.length * 8 })
  } as unknown as CanvasRenderingContext2D;

  const origCreateElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const el = origCreateElement(tagName);
    if (tagName.toLowerCase() === 'canvas') {
      const canvasEl = el as HTMLCanvasElement;
      createdCanvas = canvasEl;
      vi.spyOn(canvasEl, 'getContext').mockReturnValue(stubCtx);
      vi.spyOn(canvasEl, 'toBlob').mockImplementation((cb: BlobCallback) => {
        cb(new Blob(['png-bytes'], { type: 'image/png' }));
      });
    }
    return el;
  }) as typeof document.createElement);

  return {
    fillRectCalls,
    clipCalls,
    fillTextCalls,
    getCreatedCanvas: () => createdCanvas
  };
}

describe('renderSceneToPngBlob', () => {
  it('returns undefined for an empty board', async () => {
    const elements = createElementRegistry();
    const emptyScene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: []
    };

    const result = await renderSceneToPngBlob(emptyScene, {
      theme: 'light',
      transparent: false,
      scale: 1,
      elements
    });
    expect(result).toBeUndefined();
  });

  it('waits for handwritten font with board text, paints labels & arrow clips, and honors scale and theme without mutating active theme', async () => {
    const fontLoadSpy = vi.fn().mockResolvedValue([]);
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load: fontLoadSpy,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }
    });

    // Active app theme is dark-dimmed, export requests light
    document.documentElement.setAttribute('data-theme', 'dark-dimmed');
    const styleSheet = document.createElement('style');
    styleSheet.textContent = `
      :root { --color-wb-canvas-bg: rgb(34, 39, 46); --color-wb-stroke-default: rgb(205, 217, 229); }
      [data-wb-theme='light'] { --color-wb-canvas-bg: rgb(255, 255, 255); --color-wb-stroke-default: rgb(17, 24, 39); }
    `;
    document.head.appendChild(styleSheet);

    const mocks = setupExportCanvasMocks();
    const elements = createElementRegistry();
    elements.register(rectangleElement);
    elements.register(arrowElement);
    elements.register(textElement);

    const arrow: ArrowElement = {
      id: 'a1',
      type: 'arrow',
      x: 100,
      y: 100,
      width: 200,
      height: 0,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE, roughness: 0 },
      points: [
        [0, 0],
        [200, 0]
      ],
      startHead: 'none',
      endHead: 'arrow'
    };
    const label: TextElement = {
      ...textElement.createDefault({
        id: 'lbl1',
        x: 160,
        y: 88,
        text: 'Flow Ω',
        font: 'hand',
        containerId: 'a1',
        labelPosition: 0.5
      }),
      width: 80,
      height: 24
    };

    const scene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [arrow, label]
    };

    const blob = await renderSceneToPngBlob(scene, {
      theme: 'light',
      transparent: false,
      scale: 2,
      elements,
      measureEnv: createMockMeasureEnv()
    });

    expect(blob).toBeInstanceOf(Blob);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark-dimmed');
    // Waited for handwritten font with the board's text
    expect(fontLoadSpy).toHaveBeenCalledTimes(1);
    expect(fontLoadSpy.mock.calls[0][1]).toContain('Ω');

    // Scale 2x applied to canvas dimensions (union ~200x24 + margins + 24px padding)
    const canvas = mocks.getCreatedCanvas()!;
    expect(canvas.width).toBeGreaterThan(400);
    expect(canvas.height).toBeGreaterThan(100);

    // Non-transparent background painted with light theme canvasBg
    expect(mocks.fillRectCalls.length).toBeGreaterThanOrEqual(1);
    expect(mocks.fillRectCalls[0].fillStyle).toBe('rgb(255, 255, 255)');

    // Arrow label clip gap ('evenodd') and label text were painted
    expect(mocks.clipCalls).toContainEqual(['evenodd']);
    expect(mocks.fillTextCalls.some(args => args[0] === 'Flow Ω')).toBe(true);

    // Transparent mode skips background fillRect
    mocks.fillRectCalls.length = 0;
    const transparentBlob = await renderSceneToPngBlob(scene, {
      theme: 'light',
      transparent: true,
      scale: 1,
      elements,
      measureEnv: createMockMeasureEnv()
    });
    expect(transparentBlob).toBeInstanceOf(Blob);
    expect(mocks.fillRectCalls).toHaveLength(0);

    styleSheet.remove();
  });

  it('clamps scale so oversized boards respect sane maximum canvas dimensions', () => {
    const scale = computeExportCanvasScale(10_000, 10_000, 2);
    expect(Math.floor(10_000 * scale)).toBeLessThanOrEqual(MAX_EXPORT_CANVAS_DIMENSION);
    expect(Math.floor(10_000 * scale) * Math.floor(10_000 * scale)).toBeLessThanOrEqual(32_000_000);
  });

  it('includes sufficient stroke and arrowhead margin with padding: 0', () => {
    const elements = createElementRegistry();
    elements.register(arrowElement);
    const arrow: ArrowElement = {
      id: 'a-edge',
      type: 'arrow',
      x: 100,
      y: 100,
      width: 100,
      height: 0,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE, strokeWidth: 4 },
      points: [
        [0, 0],
        [100, 0]
      ],
      startHead: 'none',
      endHead: 'arrow'
    };

    const bounds = computeExportSceneBounds([arrow], elements, 0);
    expect(bounds).toBeDefined();
    expect(bounds!.x).toBeLessThanOrEqual(86);
    expect(bounds!.x + bounds!.width).toBeGreaterThanOrEqual(214);
    expect(bounds!.y).toBeLessThanOrEqual(86);
    expect(bounds!.y + bounds!.height).toBeGreaterThanOrEqual(114);

    // Multi-point curved arrow includes curve bulge beyond control points in export bounds
    const curvedMulti: ArrowElement = {
      ...arrow,
      id: 'a-multi-curved',
      pathType: 'curved',
      points: [
        [0, 0],
        [10, 50],
        [180, -30],
        [200, 0]
      ]
    };
    const multiBounds = computeExportSceneBounds([curvedMulti], elements, 0);
    expect(multiBounds).toBeDefined();
    expect(multiBounds!.height).toBeGreaterThan(80 + 28);
  });
});
