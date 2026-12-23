import { isRecord } from '@shared/utils/guards';
import type {
  StrokeStyle,
  WhiteboardElement,
  WhiteboardScene
} from '@ext/whiteboard/shared/format';
import type {
  DrawClipOp,
  DrawContourOp,
  DrawOp,
  DrawPathOp,
  DrawRoughOp,
  DrawTextOp,
  MeasureEnv,
  RoughOp
} from '@ext/whiteboard/renderer/core/drawOps';
import type { CanvasSize, ViewportState } from '@ext/whiteboard/renderer/core/editorContext';
import {
  boundsCenter,
  boundsIntersect,
  expandBounds,
  toLocalPoint,
  type Bounds
} from '@ext/whiteboard/renderer/core/geometry';
import {
  getElementBounds,
  isBaseElement,
  isBoundLabelElement
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import { getVisibleSceneBounds } from '@ext/whiteboard/renderer/core/viewport';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { DrawCache } from './drawCache';
import { buildCanvasFont } from './measureEnv';
import { getWhiteboardPalette, type WhiteboardPalette } from './theme';

const CULL_PADDING_BASE = 24;
const EXCLUDE_CLIP_MARGIN = 1_000_000;

/** Reset transforms, clear the backing pixel buffer, and apply the DPR scale transform. */
export function prepareCanvasFrame(
  ctx: CanvasRenderingContext2D,
  canvasSize: CanvasSize,
  dpr: number
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, Math.round(canvasSize.width * dpr), Math.round(canvasSize.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function getLineDash(style: StrokeStyle, strokeWidth: number): number[] {
  if (style === 'dashed') {
    return [Math.max(6, strokeWidth * 4), Math.max(4, strokeWidth * 2.5)];
  }
  if (style === 'dotted') {
    return [Math.max(1.5, strokeWidth * 0.75), Math.max(3, strokeWidth * 2)];
  }
  return [];
}

function traceRoundedRectPath(ctx: CanvasRenderingContext2D, rect: Bounds, radius = 0): void {
  const r = Math.min(Math.max(0, radius), rect.width / 2, rect.height / 2);
  if (r <= 0) {
    ctx.rect(rect.x, rect.y, rect.width, rect.height);
    return;
  }
  const { x, y, width, height } = rect;
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function traceRoughOps(ctx: CanvasRenderingContext2D, ops: readonly RoughOp[]): void {
  ctx.beginPath();
  for (const item of ops) {
    const d = item.data;
    switch (item.op) {
      case 'move':
        ctx.moveTo(d[0], d[1]);
        break;
      case 'bcurveTo':
        ctx.bezierCurveTo(d[0], d[1], d[2], d[3], d[4], d[5]);
        break;
      case 'lineTo':
        ctx.lineTo(d[0], d[1]);
        break;
    }
  }
}

function paintPathOp(
  ctx: CanvasRenderingContext2D,
  op: DrawPathOp,
  palette: WhiteboardPalette
): void {
  ctx.save();
  if (op.opacity !== undefined) ctx.globalAlpha *= op.opacity;
  ctx.beginPath();
  for (const cmd of op.commands) {
    switch (cmd.cmd) {
      case 'M':
        ctx.moveTo(cmd.x, cmd.y);
        break;
      case 'L':
        ctx.lineTo(cmd.x, cmd.y);
        break;
      case 'Q':
        ctx.quadraticCurveTo(cmd.cx, cmd.cy, cmd.x, cmd.y);
        break;
      case 'C':
        ctx.bezierCurveTo(cmd.c1x, cmd.c1y, cmd.c2x, cmd.c2y, cmd.x, cmd.y);
        break;
      case 'Z':
        ctx.closePath();
        break;
    }
  }

  if (op.fill !== undefined && op.fill !== 'transparent') {
    ctx.fillStyle = palette.fill[op.fill];
    ctx.fill();
  }
  if (op.stroke !== undefined) {
    const strokeWidth = op.strokeWidth ?? 1;
    ctx.strokeStyle = palette.stroke[op.stroke];
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = op.lineCap ?? 'round';
    ctx.lineJoin = op.lineJoin ?? 'round';
    ctx.setLineDash(getLineDash(op.strokeStyle ?? 'solid', strokeWidth));
    ctx.stroke();
  }
  ctx.restore();
}

function paintContourOp(
  ctx: CanvasRenderingContext2D,
  op: DrawContourOp,
  palette: WhiteboardPalette
): void {
  if (op.points.length === 0) return;
  ctx.save();
  if (op.opacity !== undefined) ctx.globalAlpha *= op.opacity;
  ctx.fillStyle = palette.stroke[op.color];
  ctx.beginPath();
  if (op.points.length === 1) {
    ctx.arc(op.points[0][0], op.points[0][1], 1, 0, Math.PI * 2);
  } else {
    ctx.moveTo(op.points[0][0], op.points[0][1]);
    for (let i = 1; i < op.points.length; i += 1) {
      ctx.lineTo(op.points[i][0], op.points[i][1]);
    }
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}

/** Paint a `DrawRoughOp` matching `roughjs` `RoughCanvas` drawing semantics. */
function paintRoughOp(
  ctx: CanvasRenderingContext2D,
  op: DrawRoughOp,
  palette: WhiteboardPalette
): void {
  const { drawable } = op;
  for (const drawing of drawable.sets) {
    switch (drawing.type) {
      case 'path': {
        if (op.stroke === undefined) break;
        ctx.save();
        if (op.opacity !== undefined) ctx.globalAlpha *= op.opacity;
        ctx.strokeStyle = palette.stroke[op.stroke];
        ctx.lineWidth = op.strokeWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash(getLineDash(op.strokeStyle, op.strokeWidth));
        traceRoughOps(ctx, drawing.ops);
        ctx.stroke();
        ctx.restore();
        break;
      }
      case 'fillPath': {
        if (op.fill === undefined || op.fill === 'transparent') break;
        ctx.save();
        if (op.opacity !== undefined) ctx.globalAlpha *= op.opacity;
        ctx.fillStyle = palette.fill[op.fill];
        const fillRule: CanvasFillRule =
          drawable.shape === 'curve' || drawable.shape === 'polygon' || drawable.shape === 'path'
            ? 'evenodd'
            : 'nonzero';
        traceRoughOps(ctx, drawing.ops);
        ctx.fill(fillRule);
        ctx.restore();
        break;
      }
      case 'fillSketch': {
        if (op.fill === undefined || op.fill === 'transparent') break;
        ctx.save();
        if (op.opacity !== undefined) ctx.globalAlpha *= op.opacity;
        const fweight =
          op.fillWeight !== undefined && op.fillWeight >= 0 ? op.fillWeight : op.strokeWidth / 2;
        ctx.strokeStyle = palette.fill[op.fill];
        ctx.lineWidth = fweight;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        traceRoughOps(ctx, drawing.ops);
        ctx.stroke();
        ctx.restore();
        break;
      }
    }
  }
}

function paintClipOp(
  ctx: CanvasRenderingContext2D,
  op: DrawClipOp,
  palette: WhiteboardPalette
): void {
  ctx.save();
  ctx.beginPath();
  if (op.mode === 'include') {
    traceRoundedRectPath(ctx, op.rect, op.radius);
    ctx.clip();
  } else {
    ctx.rect(
      op.rect.x - EXCLUDE_CLIP_MARGIN,
      op.rect.y - EXCLUDE_CLIP_MARGIN,
      op.rect.width + EXCLUDE_CLIP_MARGIN * 2,
      op.rect.height + EXCLUDE_CLIP_MARGIN * 2
    );
    traceRoundedRectPath(ctx, op.rect, op.radius);
    ctx.clip('evenodd');
  }
  paintDrawOps(ctx, op.ops, palette);
  ctx.restore();
}

function paintTextOp(
  ctx: CanvasRenderingContext2D,
  op: DrawTextOp,
  palette: WhiteboardPalette
): void {
  ctx.save();
  if (op.opacity !== undefined) ctx.globalAlpha *= op.opacity;
  ctx.fillStyle = palette.stroke[op.color];
  ctx.font = buildCanvasFont(op.font, op.fontSize);
  ctx.textBaseline = 'top';
  ctx.textAlign = op.align;

  const lines = op.lines ?? op.text.split('\n');
  const lineHeightPx = op.fontSize * op.lineHeight;
  const totalHeight = lines.length * lineHeightPx;

  let startY = op.bounds.y;
  if (op.verticalAlign === 'middle') {
    startY = op.bounds.y + (op.bounds.height - totalHeight) / 2;
  } else if (op.verticalAlign === 'bottom') {
    startY = op.bounds.y + op.bounds.height - totalHeight;
  }

  let drawX = op.bounds.x;
  if (op.align === 'center') {
    drawX = op.bounds.x + op.bounds.width / 2;
  } else if (op.align === 'right') {
    drawX = op.bounds.x + op.bounds.width;
  }

  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillText(lines[i], drawX, startY + i * lineHeightPx);
  }
  ctx.restore();
}

/** Paint a sequence of pure `DrawOp` instructions in local space against `palette`. */
export function paintDrawOps(
  ctx: CanvasRenderingContext2D,
  ops: readonly DrawOp[],
  palette: WhiteboardPalette
): void {
  for (const op of ops) {
    switch (op.kind) {
      case 'path':
        paintPathOp(ctx, op, palette);
        break;
      case 'contour':
        paintContourOp(ctx, op, palette);
        break;
      case 'rough':
        paintRoughOp(ctx, op, palette);
        break;
      case 'clip':
        paintClipOp(ctx, op, palette);
        break;
      case 'text':
        paintTextOp(ctx, op, palette);
        break;
    }
  }
}

function paintUnknownElementPlaceholder(
  ctx: CanvasRenderingContext2D,
  el: WhiteboardElement,
  palette: WhiteboardPalette
): void {
  ctx.save();
  ctx.strokeStyle = palette.stroke.default;
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.rect(0, 0, el.width, el.height);
  ctx.stroke();

  if (el.width >= 48 && el.height >= 20) {
    ctx.setLineDash([]);
    ctx.fillStyle = palette.stroke.default;
    ctx.font = buildCanvasFont('normal', 12);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Unsupported element', el.width / 2, el.height / 2);
  }
  ctx.restore();
}

/** Paint a single element with its position and rotation transform. */
export function paintElement(
  ctx: CanvasRenderingContext2D,
  el: WhiteboardElement,
  options: {
    elements: ElementRegistry;
    measureEnv: MeasureEnv;
    palette: WhiteboardPalette;
    drawCache?: DrawCache;
    labelBox?: Bounds;
  }
): void {
  const def = options.elements.get(el.type);
  ctx.save();
  const angle = el.angle ?? 0;
  if (angle !== 0) {
    ctx.translate(el.x + el.width / 2, el.y + el.height / 2);
    ctx.rotate(angle);
    ctx.translate(-el.width / 2, -el.height / 2);
  } else {
    ctx.translate(el.x, el.y);
  }

  if (!def || !isBaseElement(el)) {
    paintUnknownElementPlaceholder(ctx, el, options.palette);
  } else {
    const drawCtx = { measureText: options.measureEnv.measureText, labelBox: options.labelBox };
    const ops = options.drawCache
      ? options.drawCache.getOps(el, def, drawCtx)
      : def.draw(el, drawCtx);
    paintDrawOps(ctx, ops, options.palette);
  }
  ctx.restore();
}

function collectLabelBoxes(
  effectiveElements: readonly WhiteboardElement[],
  elements: ElementRegistry
): Map<string, Bounds> {
  const byId = new Map<string, WhiteboardElement>();
  for (const el of effectiveElements) {
    byId.set(el.id, el);
  }

  const labelBoxes = new Map<string, Bounds>();
  for (const el of effectiveElements) {
    if (!isBoundLabelElement(el)) continue;
    if ('text' in el && typeof el.text === 'string' && el.text.length === 0) continue;
    const container = byId.get(el.containerId);
    if (!container) continue;
    const labelBounds = getElementBounds(el, elements.get(el.type));
    const angle = container.angle ?? 0;
    if (angle !== 0) {
      const containerBox: Bounds = {
        x: container.x,
        y: container.y,
        width: container.width,
        height: container.height
      };
      const localCenter = toLocalPoint(boundsCenter(labelBounds), containerBox, angle);
      labelBoxes.set(container.id, {
        x: localCenter.x - labelBounds.width / 2,
        y: localCenter.y - labelBounds.height / 2,
        width: labelBounds.width,
        height: labelBounds.height
      });
    } else {
      labelBoxes.set(container.id, {
        x: labelBounds.x - container.x,
        y: labelBounds.y - container.y,
        width: labelBounds.width,
        height: labelBounds.height
      });
    }
  }
  return labelBoxes;
}

function getSafeStrokeWidth(el: WhiteboardElement): number {
  if ('style' in el && isRecord(el.style) && typeof el.style.strokeWidth === 'number') {
    const value = el.style.strokeWidth;
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return 2;
}

export interface PaintSceneOptions {
  scene: WhiteboardScene;
  elements: ElementRegistry;
  measureEnv: MeasureEnv;
  viewport: ViewportState;
  canvasSize: CanvasSize;
  dpr?: number;
  palette?: WhiteboardPalette;
  drawCache?: DrawCache;
  drafts?: ReadonlyMap<string, WhiteboardElement>;
  hiddenElementIds?: ReadonlySet<string>;
  transparentBackground?: boolean;
}

/**
 * Paint the whiteboard scene canvas with DPR scaling, viewport culling, cached local ops,
 * and draft overrides rendered in true scene layer order.
 */
export function paintSceneCanvas(ctx: CanvasRenderingContext2D, options: PaintSceneOptions): void {
  const dpr = options.dpr ?? 1;
  const { canvasSize, viewport, scene } = options;
  if (canvasSize.width <= 0 || canvasSize.height <= 0) return;

  const palette = options.palette ?? getWhiteboardPalette();
  prepareCanvasFrame(ctx, canvasSize, dpr);
  if (!options.transparentBackground) {
    ctx.fillStyle = palette.canvasBg;
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
  }

  ctx.scale(viewport.zoom, viewport.zoom);
  ctx.translate(viewport.scrollX, viewport.scrollY);

  const effectiveElements = options.drafts?.size
    ? scene.elements.map(el => options.drafts!.get(el.id) ?? el)
    : scene.elements;

  const activeIds = new Set(effectiveElements.map(el => el.id));
  options.drawCache?.prune(activeIds);

  const labelBoxes = collectLabelBoxes(effectiveElements, options.elements);
  const visibleBounds = getVisibleSceneBounds(viewport, canvasSize, 0);

  for (const el of effectiveElements) {
    if (options.hiddenElementIds?.has(el.id)) continue;

    const def = options.elements.get(el.type);
    const bounds = getElementBounds(el, def);
    const strokeWidth = getSafeStrokeWidth(el);
    const cullBounds = expandBounds(bounds, CULL_PADDING_BASE + strokeWidth * 4);
    if (!boundsIntersect(cullBounds, visibleBounds)) continue;

    paintElement(ctx, el, {
      elements: options.elements,
      measureEnv: options.measureEnv,
      palette,
      drawCache: options.drawCache,
      labelBox: labelBoxes.get(el.id)
    });
  }
}
