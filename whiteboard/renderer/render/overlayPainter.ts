import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type {
  BindingHighlight,
  CanvasSize,
  EditorMode,
  SnapGuide,
  ViewportState
} from '@ext/whiteboard/renderer/core/editorContext';
import { unionBounds, type Bounds } from '@ext/whiteboard/renderer/core/geometry';
import {
  BOX_HANDLE_SIZE_PX,
  ENDPOINT_HANDLE_RADIUS_PX,
  MIDDLE_HANDLE_RADIUS_PX,
  ROTATION_HANDLE_RADIUS_PX,
  getBoxHandlePoints,
  getElementEndpoints,
  getElementInteriorHandles,
  getElementMiddleHandles,
  getRotationHandleGeometry,
  getVisibleBoxHandles,
  type LinearMiddleHandle,
  type LinearPointHandle
} from '@ext/whiteboard/renderer/core/handles';
import {
  canRotateSelection,
  getSelectionRotationFrame,
  type RotationFrame
} from '@ext/whiteboard/renderer/core/rotation';
import { getElementBounds, isBaseElement } from '@ext/whiteboard/renderer/core/sceneHelpers';
import { sceneToScreen } from '@ext/whiteboard/renderer/core/viewport';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { paintElement, prepareCanvasFrame } from './painter';
import { getWhiteboardPalette, type WhiteboardPalette } from './theme';

export interface PaintOverlayOptions {
  elements: ElementRegistry;
  measureEnv: MeasureEnv;
  viewport: ViewportState;
  canvasSize: CanvasSize;
  mode: EditorMode;
  dpr?: number;
  palette?: WhiteboardPalette;
  selectedElements: readonly WhiteboardElement[];
  previewElements?: readonly WhiteboardElement[];
  hoveredElement?: WhiteboardElement;
  marquee?: Bounds;
  snapGuides?: readonly SnapGuide[];
  bindingHighlight?: BindingHighlight;
  highlightedTarget?: WhiteboardElement;
  rotationFrame?: RotationFrame;
}

function strokeScreenBounds(
  ctx: CanvasRenderingContext2D,
  bounds: Bounds,
  viewport: ViewportState,
  color: string,
  lineWidth: number,
  dash: number[] = [],
  angle = 0
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash(dash);
  ctx.beginPath();
  if (angle === 0) {
    const topLeft = sceneToScreen({ x: bounds.x, y: bounds.y }, viewport);
    const bottomRight = sceneToScreen(
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
      viewport
    );
    ctx.rect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
  } else {
    const corners = getBoxHandlePoints(bounds, angle);
    const nw = sceneToScreen(corners.nw, viewport);
    const ne = sceneToScreen(corners.ne, viewport);
    const se = sceneToScreen(corners.se, viewport);
    const sw = sceneToScreen(corners.sw, viewport);
    ctx.moveTo(nw.x, nw.y);
    ctx.lineTo(ne.x, ne.y);
    ctx.lineTo(se.x, se.y);
    ctx.lineTo(sw.x, sw.y);
    ctx.closePath();
  }
  ctx.stroke();
  ctx.restore();
}

function drawBoxHandles(
  ctx: CanvasRenderingContext2D,
  bounds: Bounds,
  angle: number,
  viewport: ViewportState,
  palette: WhiteboardPalette
): void {
  const handles = getBoxHandlePoints(bounds, angle);
  const visibleHandles = getVisibleBoxHandles(bounds, viewport.zoom);
  const half = BOX_HANDLE_SIZE_PX / 2;

  ctx.save();
  ctx.fillStyle = palette.canvasBg;
  ctx.strokeStyle = palette.selection;
  ctx.lineWidth = 1;

  for (const key of visibleHandles) {
    const screen = sceneToScreen(handles[key], viewport);
    ctx.beginPath();
    ctx.rect(screen.x - half, screen.y - half, BOX_HANDLE_SIZE_PX, BOX_HANDLE_SIZE_PX);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawRotationHandle(
  ctx: CanvasRenderingContext2D,
  bounds: Bounds,
  angle: number,
  viewport: ViewportState,
  palette: WhiteboardPalette
): void {
  const { stemStart, handleCenter } = getRotationHandleGeometry(bounds, viewport.zoom, angle);
  const sStart = sceneToScreen(stemStart, viewport);
  const sHandle = sceneToScreen(handleCenter, viewport);

  ctx.save();
  ctx.strokeStyle = palette.selection;
  ctx.fillStyle = palette.canvasBg;
  ctx.lineWidth = 1;

  ctx.beginPath();
  ctx.moveTo(sStart.x, sStart.y);
  ctx.lineTo(sHandle.x, sHandle.y);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(sHandle.x, sHandle.y, ROTATION_HANDLE_RADIUS_PX, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawLinearHandles(
  ctx: CanvasRenderingContext2D,
  start: { x: number; y: number },
  end: { x: number; y: number },
  interiorHandles: readonly LinearPointHandle[],
  middleHandles: readonly LinearMiddleHandle[],
  viewport: ViewportState,
  palette: WhiteboardPalette
): void {
  const sStart = sceneToScreen(start, viewport);
  const sEnd = sceneToScreen(end, viewport);

  ctx.save();
  ctx.fillStyle = palette.canvasBg;
  ctx.strokeStyle = palette.selection;
  ctx.lineWidth = 1;

  for (const pt of [sStart, sEnd]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, ENDPOINT_HANDLE_RADIUS_PX, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  for (const handle of interiorHandles) {
    const sPt = sceneToScreen(handle.point, viewport);
    ctx.beginPath();
    ctx.arc(sPt.x, sPt.y, ENDPOINT_HANDLE_RADIUS_PX, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  if (middleHandles.length > 0) {
    ctx.fillStyle = palette.selectionFill;
    for (const handle of middleHandles) {
      const sMid = sceneToScreen(handle.point, viewport);
      ctx.beginPath();
      ctx.arc(sMid.x, sMid.y, MIDDLE_HANDLE_RADIUS_PX, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawBindingHighlight(
  ctx: CanvasRenderingContext2D,
  options: PaintOverlayOptions,
  palette: WhiteboardPalette
): void {
  const { viewport } = options;
  if (options.bindingHighlight) {
    if (options.highlightedTarget) {
      const target = options.highlightedTarget;
      const def = options.elements.get(target.type);
      const isRotatedBox =
        def &&
        isBaseElement(target) &&
        def.capabilities.handles === 'box' &&
        (target.angle ?? 0) !== 0;
      const baseBounds = isRotatedBox
        ? { x: target.x, y: target.y, width: target.width, height: target.height }
        : getElementBounds(target, def);
      strokeScreenBounds(
        ctx,
        {
          x: baseBounds.x - 4 / viewport.zoom,
          y: baseBounds.y - 4 / viewport.zoom,
          width: baseBounds.width + 8 / viewport.zoom,
          height: baseBounds.height + 8 / viewport.zoom
        },
        viewport,
        palette.selection,
        2,
        [],
        isRotatedBox ? (target.angle ?? 0) : 0
      );
    }
    const pt = sceneToScreen(options.bindingHighlight.point, viewport);
    ctx.save();
    ctx.fillStyle = palette.selection;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawHoverOutline(
  ctx: CanvasRenderingContext2D,
  options: PaintOverlayOptions,
  palette: WhiteboardPalette
): void {
  const { viewport } = options;
  if (options.mode === 'edit' && options.hoveredElement) {
    const hovered = options.hoveredElement;
    const def = options.elements.get(hovered.type);
    const isAlreadySelected = options.selectedElements.some(sel => sel.id === hovered.id);
    if (def && isBaseElement(hovered) && !isAlreadySelected) {
      const isBox = def.capabilities.handles === 'box';
      const hoverBounds = isBox
        ? { x: hovered.x, y: hovered.y, width: hovered.width, height: hovered.height }
        : getElementBounds(hovered, def);
      ctx.save();
      ctx.globalAlpha *= 0.45;
      strokeScreenBounds(
        ctx,
        hoverBounds,
        viewport,
        palette.selection,
        1,
        [],
        isBox ? (hovered.angle ?? 0) : 0
      );
      ctx.restore();
    }
  }
}

function drawSingleSelection(
  ctx: CanvasRenderingContext2D,
  options: PaintOverlayOptions,
  palette: WhiteboardPalette
): void {
  const { viewport } = options;
  const selected = options.selectedElements[0];
  const def = options.elements.get(selected.type);
  const unrotatedBox: Bounds = {
    x: selected.x,
    y: selected.y,
    width: selected.width,
    height: selected.height
  };
  const angle = selected.angle ?? 0;
  const endpoints = def ? getElementEndpoints(selected, def) : undefined;

  if (def && endpoints) {
    const frame = canRotateSelection(options.selectedElements, options.elements)
      ? (options.rotationFrame ??
        getSelectionRotationFrame(options.selectedElements, options.elements))
      : undefined;
    if (frame) {
      strokeScreenBounds(ctx, frame.bounds, viewport, palette.selection, 1, [6, 3], frame.angle);
      if (options.mode === 'edit') {
        drawRotationHandle(ctx, frame.bounds, frame.angle, viewport, palette);
      }
    }
    if (options.mode === 'edit') {
      const interiorHandles = getElementInteriorHandles(selected, def);
      const middleHandles = getElementMiddleHandles(selected, def, viewport.zoom);
      drawLinearHandles(
        ctx,
        endpoints.start,
        endpoints.end,
        interiorHandles,
        middleHandles,
        viewport,
        palette
      );
    }
  } else {
    strokeScreenBounds(ctx, unrotatedBox, viewport, palette.selection, 1, def ? [] : [4, 4], angle);
    if (def && isBaseElement(selected) && options.mode === 'edit') {
      drawRotationHandle(ctx, unrotatedBox, angle, viewport, palette);
      drawBoxHandles(ctx, unrotatedBox, angle, viewport, palette);
    }
  }
}

function drawMultiSelection(
  ctx: CanvasRenderingContext2D,
  options: PaintOverlayOptions,
  palette: WhiteboardPalette
): void {
  const { viewport } = options;
  const allBounds = options.selectedElements.map(el =>
    getElementBounds(el, options.elements.get(el.type))
  );
  for (const el of options.selectedElements) {
    const def = options.elements.get(el.type);
    const isRotatedBox = (!def || def.capabilities.handles === 'box') && (el.angle ?? 0) !== 0;
    const itemBounds = isRotatedBox
      ? { x: el.x, y: el.y, width: el.width, height: el.height }
      : getElementBounds(el, def);
    ctx.save();
    ctx.globalAlpha *= 0.5;
    strokeScreenBounds(
      ctx,
      itemBounds,
      viewport,
      palette.selection,
      1,
      [],
      isRotatedBox ? (el.angle ?? 0) : 0
    );
    ctx.restore();
  }
  const combined = unionBounds(allBounds);
  const frame = options.rotationFrame ?? (combined ? { bounds: combined, angle: 0 } : undefined);
  if (frame) {
    strokeScreenBounds(ctx, frame.bounds, viewport, palette.selection, 1, [6, 3], frame.angle);
    if (options.mode === 'edit' && canRotateSelection(options.selectedElements, options.elements)) {
      drawRotationHandle(ctx, frame.bounds, frame.angle, viewport, palette);
    }
  }
}

/**
 * Paint the overlay canvas: new-element previews, hover highlight, selection box/handles,
 * marquee box, snapping guides, and binding highlights.
 */
export function paintOverlayCanvas(
  ctx: CanvasRenderingContext2D,
  options: PaintOverlayOptions
): void {
  const dpr = options.dpr ?? 1;
  const { canvasSize, viewport } = options;
  if (canvasSize.width <= 0 || canvasSize.height <= 0) return;

  const palette = options.palette ?? getWhiteboardPalette();
  prepareCanvasFrame(ctx, canvasSize, dpr);

  if (options.previewElements && options.previewElements.length > 0) {
    ctx.save();
    ctx.scale(viewport.zoom, viewport.zoom);
    ctx.translate(viewport.scrollX, viewport.scrollY);
    for (const preview of options.previewElements) {
      paintElement(ctx, preview, {
        elements: options.elements,
        measureEnv: options.measureEnv,
        palette
      });
    }
    ctx.restore();
  }

  drawBindingHighlight(ctx, options, palette);
  drawHoverOutline(ctx, options, palette);

  if (options.selectedElements.length === 1) {
    drawSingleSelection(ctx, options, palette);
  } else if (options.selectedElements.length > 1) {
    drawMultiSelection(ctx, options, palette);
  }

  if (options.marquee) {
    const topLeft = sceneToScreen({ x: options.marquee.x, y: options.marquee.y }, viewport);
    const bottomRight = sceneToScreen(
      {
        x: options.marquee.x + options.marquee.width,
        y: options.marquee.y + options.marquee.height
      },
      viewport
    );
    const w = bottomRight.x - topLeft.x;
    const h = bottomRight.y - topLeft.y;
    ctx.save();
    ctx.fillStyle = palette.selectionFill;
    ctx.strokeStyle = palette.selection;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(topLeft.x, topLeft.y, w, h);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (options.snapGuides && options.snapGuides.length > 0) {
    ctx.save();
    ctx.strokeStyle = palette.snapGuide;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const guide of options.snapGuides) {
      const fromScene =
        guide.axis === 'x'
          ? { x: guide.position, y: guide.start }
          : { x: guide.start, y: guide.position };
      const toScene =
        guide.axis === 'x'
          ? { x: guide.position, y: guide.end }
          : { x: guide.end, y: guide.position };
      const fromScreen = sceneToScreen(fromScene, viewport);
      const toScreen = sceneToScreen(toScene, viewport);
      ctx.beginPath();
      ctx.moveTo(fromScreen.x, fromScreen.y);
      ctx.lineTo(toScreen.x, toScreen.y);
      ctx.stroke();
    }
    ctx.restore();
  }
}
