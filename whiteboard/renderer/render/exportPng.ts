import { isRecord } from '@shared/utils/guards';
import type { WhiteboardElement, WhiteboardScene } from '@ext/whiteboard/shared/format';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import { expandBounds, unionBounds, type Bounds } from '@ext/whiteboard/renderer/core/geometry';
import { getElementBounds } from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { loadHandwrittenFont } from './font';
import { createCanvasMeasureEnv } from './measureEnv';
import { paintSceneCanvas } from './painter';
import { getWhiteboardPalette, type WhiteboardThemeId } from './theme';

export const DEFAULT_EXPORT_PADDING = 24;
export const MAX_EXPORT_CANVAS_DIMENSION = 8192;
export const MAX_EXPORT_CANVAS_PIXELS = 32_000_000;

export interface ExportPngOptions {
  theme: WhiteboardThemeId;
  transparent: boolean;
  scale: 1 | 2;
  elements: ElementRegistry;
  measureEnv?: MeasureEnv;
  padding?: number;
}

function collectHandwrittenSampleText(elements: readonly WhiteboardElement[]): string {
  const chars = new Set<string>();
  let hasHandText = false;

  for (const el of elements) {
    if (!('text' in el) || typeof el.text !== 'string' || el.text.length === 0) continue;
    const isHand = !('font' in el) || el.font === 'hand';
    if (!isHand) continue;
    hasHandText = true;
    for (const ch of el.text) {
      chars.add(ch);
    }
  }

  return hasHandText ? [...chars].join('') : '';
}

function getStrokeMargin(el: WhiteboardElement): number {
  const width =
    'style' in el && isRecord(el.style) && typeof el.style.strokeWidth === 'number'
      ? Number.isFinite(el.style.strokeWidth) && el.style.strokeWidth > 0
        ? el.style.strokeWidth
        : 2
      : 2;
  if (el.type === 'arrow') {
    return Math.max(Math.ceil(width * 2.5), 14);
  }
  if (el.type === 'draw') {
    // getStroke contour widens freehand strokes roughly 2x radius around centerline
    return Math.ceil(width * 2.5) + 2;
  }
  return Math.ceil(width) + 2;
}

/** Compute scene export bounds including stroke margin and padding, or `undefined` if empty. */
export function computeExportSceneBounds(
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry,
  padding: number = DEFAULT_EXPORT_PADDING
): Bounds | undefined {
  if (elements.length === 0) return undefined;
  const boxes = elements.map(el => {
    const base = getElementBounds(el, registry.get(el.type));
    return expandBounds(base, getStrokeMargin(el));
  });
  const union = unionBounds(boxes);
  if (!union) return undefined;
  const safePadding = Math.max(0, padding);
  const padded = expandBounds(union, safePadding);
  if (padded.width <= 0 || padded.height <= 0) {
    return {
      x: padded.x,
      y: padded.y,
      width: Math.max(1, padded.width),
      height: Math.max(1, padded.height)
    };
  }
  return padded;
}

/** Clamp requested scale so exported canvas stays within safe browser pixel limits. */
export function computeExportCanvasScale(
  sceneWidth: number,
  sceneHeight: number,
  requestedScale: number
): number {
  if (sceneWidth <= 0 || sceneHeight <= 0 || requestedScale <= 0) return 1;
  const maxByWidth = MAX_EXPORT_CANVAS_DIMENSION / sceneWidth;
  const maxByHeight = MAX_EXPORT_CANVAS_DIMENSION / sceneHeight;
  const maxByArea = Math.sqrt(MAX_EXPORT_CANVAS_PIXELS / (sceneWidth * sceneHeight));
  const rawScale = Math.min(requestedScale, maxByWidth, maxByHeight, maxByArea);
  const flooredW = Math.max(1, Math.floor(sceneWidth * rawScale));
  const flooredH = Math.max(1, Math.floor(sceneHeight * rawScale));
  if (flooredW * flooredH > MAX_EXPORT_CANVAS_PIXELS) {
    return Math.max(0.01, rawScale * 0.999);
  }
  return Math.max(0.01, rawScale);
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      reject(new Error('Canvas PNG export is not supported in this environment'));
      return;
    }
    canvas.toBlob(blob => {
      if (!blob) {
        reject(new Error('Failed to encode whiteboard PNG'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

/**
 * Renders the whole board into a PNG `Blob`; resolves `undefined` for an empty board.
 * Waits for the bundled handwritten font for the board's text and resolves the requested
 * theme palette without mutating the active document theme.
 */
export async function renderSceneToPngBlob(
  scene: WhiteboardScene,
  options: ExportPngOptions
): Promise<Blob | undefined> {
  if (scene.elements.length === 0) {
    return undefined;
  }

  const sampleText = collectHandwrittenSampleText(scene.elements);
  if (sampleText.length > 0) {
    await loadHandwrittenFont(sampleText);
  }

  const bounds = computeExportSceneBounds(
    scene.elements,
    options.elements,
    options.padding ?? DEFAULT_EXPORT_PADDING
  );
  if (!bounds) {
    return undefined;
  }

  if (typeof document === 'undefined') {
    throw new Error('Document is unavailable for PNG export');
  }

  const effectiveScale = computeExportCanvasScale(bounds.width, bounds.height, options.scale);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(bounds.width * effectiveScale));
  canvas.height = Math.max(1, Math.floor(bounds.height * effectiveScale));

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable for PNG export');
  }

  const measureEnv = options.measureEnv ?? createCanvasMeasureEnv();
  const palette = getWhiteboardPalette(options.theme);

  paintSceneCanvas(ctx, {
    scene,
    elements: options.elements,
    measureEnv,
    viewport: {
      scrollX: -bounds.x,
      scrollY: -bounds.y,
      zoom: 1
    },
    canvasSize: {
      width: bounds.width,
      height: bounds.height
    },
    dpr: effectiveScale,
    palette,
    transparentBackground: options.transparent
  });

  return canvasToPngBlob(canvas);
}
