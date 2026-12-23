import type { PointTuple, TextElement, WhiteboardElement } from '@ext/whiteboard/shared/format';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { getRenderedLinearPoints } from '@ext/whiteboard/renderer/elements/shared/linearPath';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import type { MeasureEnv } from './drawOps';
import type { EditorContext } from './editorContext';
import { boundsCenter, rotatePoint, toLocalPoint, type Bounds, type Point } from './geometry';
import { getElementBounds, isBaseElement, roundElementCoords } from './sceneHelpers';
import {
  computeArrowPointAtPosition,
  computeContainerLabelLayout,
  computeVerticalAlignedY,
  getContainerTextBox
} from './textLayout';

export interface PendingTextEditResult {
  element: TextElement;
  isNew: boolean;
}

export interface TextEditorBoxLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  shouldWrap: boolean;
  maxWidth: number | undefined;
}

function resolveDef(
  type: string,
  getDef?: (t: string) => ElementDefinition | undefined,
  fallbackElements: ElementRegistry = elementRegistry
): ElementDefinition | undefined {
  return getDef?.(type) ?? fallbackElements.get(type);
}

function isTextElement(el: WhiteboardElement): el is TextElement {
  return el.type === 'text' && 'text' in el;
}

function hasLinearPoints(
  el: WhiteboardElement
): el is WhiteboardElement & { points: PointTuple[] } {
  return (
    'points' in el &&
    Array.isArray(el.points) &&
    el.points.length >= 2 &&
    Array.isArray(el.points[0]) &&
    Array.isArray(el.points[el.points.length - 1])
  );
}

/** Return the first bound label referencing `containerId`, if any. */
export function findBoundLabelForContainer(
  elements: readonly WhiteboardElement[],
  containerId: string
): TextElement | undefined {
  for (const el of elements) {
    if (isTextElement(el) && el.containerId === containerId) {
      return el;
    }
  }
  return undefined;
}

/** Return true when `element` is a text element or a labelable element that can host a bound label. */
export function canEditElementText(
  element: WhiteboardElement,
  def: ElementDefinition | undefined
): boolean {
  if (!isBaseElement(element)) return false;
  if (isTextElement(element)) return true;
  return Boolean(def?.capabilities.labelable);
}

function rotateLabelBoxAroundContainer(
  labelBox: Bounds,
  containerBox: Bounds,
  angle: number
): { x: number; y: number } {
  if (angle === 0) {
    return { x: labelBox.x, y: labelBox.y };
  }
  const rotatedCenter = rotatePoint(boundsCenter(labelBox), boundsCenter(containerBox), angle);
  return {
    x: rotatedCenter.x - labelBox.width / 2,
    y: rotatedCenter.y - labelBox.height / 2
  };
}

/**
 * Resolve an existing text/label element or create a pending (uncommitted) bound label
 * for `target` without mutating the session.
 */
export function createPendingTextForElement(
  target: WhiteboardElement,
  ctx: EditorContext,
  fallbackElements: ElementRegistry = elementRegistry
): PendingTextEditResult | undefined {
  if (!isBaseElement(target)) return undefined;
  if (isTextElement(target)) {
    return { element: target, isNew: false };
  }

  const targetDef = resolveDef(target.type, ctx.getElementDefinition, fallbackElements);
  if (!targetDef?.capabilities.labelable) return undefined;

  const existingLabel = findBoundLabelForContainer(ctx.getElements(), target.id);
  if (existingLabel) {
    return { element: existingLabel, isNew: false };
  }

  const textDef = resolveDef('text', ctx.getElementDefinition, fallbackElements);
  if (!textDef) return undefined;

  const isEndpointContainer = targetDef.capabilities.handles === 'endpoints';
  const style = ctx.getCurrentStyle();
  const extraStyle = ctx.getExtraStyle?.();
  const id = ctx.nextId();
  const seed = ctx.nextSeed();

  if (isEndpointContainer) {
    const anchor = hasLinearPoints(target)
      ? computeArrowPointAtPosition(
          getRenderedLinearPoints(target),
          { x: target.x, y: target.y },
          0.5
        )
      : boundsCenter(getElementBounds(target, targetDef));
    const created = textDef.createDefault({
      id,
      x: anchor.x,
      y: anchor.y,
      width: 0,
      height: 0,
      seed,
      style,
      ...(extraStyle !== undefined ? { font: extraStyle.font, fontSize: extraStyle.fontSize } : {}),
      text: '',
      align: 'center',
      verticalAlign: 'middle',
      autoResize: true,
      containerId: target.id,
      labelPosition: 0.5
    }) as TextElement;
    return { element: created, isNew: true };
  }

  const box = getContainerTextBox(target, targetDef);
  const targetAngle = target.angle ?? 0;
  const pos = rotateLabelBoxAroundContainer(
    box,
    { x: target.x, y: target.y, width: target.width, height: target.height },
    targetAngle
  );
  const created = textDef.createDefault({
    id,
    x: pos.x,
    y: pos.y,
    width: box.width,
    height: box.height,
    seed,
    style,
    ...(extraStyle !== undefined ? { font: extraStyle.font, fontSize: extraStyle.fontSize } : {}),
    text: '',
    align: 'center',
    verticalAlign: 'middle',
    autoResize: false,
    containerId: target.id
  }) as TextElement;
  return {
    element: targetAngle !== 0 ? { ...created, angle: targetAngle } : created,
    isNew: true
  };
}

/** Create a pending (uncommitted) standalone text element (auto-width or wrapped). */
export function createPendingStandaloneText(
  options: {
    point: Point;
    width?: number;
    height?: number;
    autoResize: boolean;
  },
  ctx: EditorContext,
  fallbackElements: ElementRegistry = elementRegistry
): TextElement | undefined {
  const textDef = resolveDef('text', ctx.getElementDefinition, fallbackElements);
  if (!textDef) return undefined;

  const extraStyle = ctx.getExtraStyle?.();
  const created = textDef.createDefault({
    id: ctx.nextId(),
    x: options.point.x,
    y: options.point.y,
    ...(options.width !== undefined ? { width: options.width } : {}),
    ...(options.height !== undefined ? { height: options.height } : {}),
    seed: ctx.nextSeed(),
    style: ctx.getCurrentStyle(),
    ...(extraStyle !== undefined
      ? {
          font: extraStyle.font,
          fontSize: extraStyle.fontSize,
          align: extraStyle.align,
          verticalAlign: extraStyle.verticalAlign
        }
      : {}),
    text: '',
    autoResize: options.autoResize
  }) as TextElement;
  return created;
}

/**
 * Start text editing on `target` (existing text, existing bound label, or new pending label).
 * Returns true if editing began.
 */
export function beginTextEditForElement(
  target: WhiteboardElement,
  ctx: EditorContext,
  fallbackElements: ElementRegistry = elementRegistry
): boolean {
  if (ctx.mode === 'view') return false;
  const pending = createPendingTextForElement(target, ctx, fallbackElements);
  if (!pending) return false;

  if (pending.isNew) {
    ctx.setPreviewElements([pending.element]);
    ctx.setSelection([target.id]);
  } else if (pending.element.containerId !== undefined) {
    ctx.setSelection([pending.element.containerId]);
  } else {
    ctx.setSelection([pending.element.id]);
  }
  ctx.startTextEdit(pending.element.id);
  return true;
}

/**
 * Start text editing on a brand-new standalone text element (click = auto width, drag = wrapped).
 */
export function beginStandaloneTextEdit(
  options: {
    point: Point;
    width?: number;
    height?: number;
    autoResize: boolean;
  },
  ctx: EditorContext,
  fallbackElements: ElementRegistry = elementRegistry
): boolean {
  if (ctx.mode === 'view') return false;
  const created = createPendingStandaloneText(options, ctx, fallbackElements);
  if (!created) return false;

  ctx.setSelection([]);
  ctx.setPreviewElements([created]);
  ctx.startTextEdit(created.id);
  return true;
}

/**
 * Check if `point` hits an element for the Text tool (`T`):
 * hits any registered element via `hitTest`, and also treats the interior of a
 * labelable shape's outline as a hit so clicking inside an empty transparent shape
 * creates a centred label.
 */
export function findTextToolHitTarget(
  ctx: EditorContext,
  point: Point,
  tolerance: number,
  fallbackElements: ElementRegistry = elementRegistry
): WhiteboardElement | undefined {
  const elements = ctx.getElements();
  const byId = new Map<string, WhiteboardElement>();
  for (const el of elements) {
    byId.set(el.id, el);
  }

  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    const def = resolveDef(el.type, ctx.getElementDefinition, fallbackElements);
    if (!def || !isBaseElement(el)) continue;

    if (def.hitTest(el, point, tolerance)) {
      if (isTextElement(el) && el.containerId !== undefined) {
        return byId.get(el.containerId) ?? el;
      }
      return el;
    }

    if (def.capabilities.labelable && def.outline && def.capabilities.handles === 'box') {
      const box: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
      const local = toLocalPoint(point, box, el.angle ?? 0);
      const outline = def.outline(el);
      if (isPointInsideOutline(local, outline)) {
        return el;
      }
    }
  }
  return undefined;
}

function isPointInsideOutline(
  local: Point,
  outline: ReturnType<NonNullable<ElementDefinition['outline']>>
): boolean {
  switch (outline.kind) {
    case 'roundedRect':
      return (
        local.x >= outline.x &&
        local.x <= outline.x + outline.width &&
        local.y >= outline.y &&
        local.y <= outline.y + outline.height
      );
    case 'ellipse':
      if (outline.rx <= 0 || outline.ry <= 0) return false;
      return (
        ((local.x - outline.cx) / outline.rx) ** 2 + ((local.y - outline.cy) / outline.ry) ** 2 <= 1
      );
    case 'polygon': {
      const pts = outline.points;
      if (pts.length < 3) return false;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
        const xi = pts[i].x;
        const yi = pts[i].y;
        const xj = pts[j].x;
        const yj = pts[j].y;
        const intersects =
          yi > local.y !== yj > local.y && local.x < ((xj - xi) * (local.y - yi)) / (yj - yi) + xi;
        if (intersects) inside = !inside;
      }
      return inside;
    }
    default: {
      const exhaustive: never = outline;
      throw new Error(`Unsupported outline kind: ${String(exhaustive)}`);
    }
  }
}

/**
 * Compute the scene-space `<textarea>` layout box while editing `el` with `draftText`.
 */
export function computeTextEditorBox(
  el: TextElement,
  draftText: string,
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry,
  measureText: MeasureEnv['measureText']
): TextEditorBoxLayout {
  const lineHeightPx = el.fontSize * el.lineHeight;
  const minWidth = Math.max(el.fontSize, 24);

  if (el.containerId !== undefined) {
    const container = elements.find(item => item.id === el.containerId);
    const containerDef = container ? registry.get(container.type) : undefined;

    if (el.labelPosition !== undefined && container && hasLinearPoints(container)) {
      const shouldWrap = !el.autoResize && el.width > 0;
      const maxWidth = shouldWrap ? el.width : undefined;
      const measured = measureText({
        text: draftText,
        font: el.font,
        fontSize: el.fontSize,
        lineHeight: el.lineHeight,
        maxWidth
      });
      const anchor = computeArrowPointAtPosition(
        getRenderedLinearPoints(container),
        { x: container.x, y: container.y },
        el.labelPosition
      );
      const width = Math.max(minWidth, maxWidth ?? measured.width);
      const height = Math.max(lineHeightPx, measured.height);
      return {
        x: anchor.x - width / 2,
        y: anchor.y - height / 2,
        width,
        height,
        angle: 0,
        shouldWrap,
        maxWidth
      };
    }

    if (container) {
      const box = getContainerTextBox(container, containerDef);
      const maxWidth = box.width > 0 ? box.width : undefined;
      const measured = measureText({
        text: draftText,
        font: el.font,
        fontSize: el.fontSize,
        lineHeight: el.lineHeight,
        maxWidth
      });
      const width = Math.max(minWidth, box.width);
      const height = Math.max(lineHeightPx, measured.height);
      const y =
        height <= box.height
          ? computeVerticalAlignedY(box, height, el.verticalAlign)
          : box.y + (box.height - height) / 2;
      const containerAngle = container.angle ?? 0;
      const pos = rotateLabelBoxAroundContainer(
        { x: box.x, y, width, height },
        { x: container.x, y: container.y, width: container.width, height: container.height },
        containerAngle
      );
      return {
        x: pos.x,
        y: pos.y,
        width,
        height,
        angle: containerAngle,
        shouldWrap: maxWidth !== undefined,
        maxWidth
      };
    }
  }

  const shouldWrap = !el.autoResize && el.width > 0;
  const maxWidth = shouldWrap ? el.width : undefined;
  const measured = measureText({
    text: draftText,
    font: el.font,
    fontSize: el.fontSize,
    lineHeight: el.lineHeight,
    maxWidth
  });
  const width = shouldWrap ? Math.max(minWidth, el.width) : Math.max(minWidth, measured.width);
  const height = Math.max(lineHeightPx, measured.height);
  return {
    x: el.x,
    y: el.y,
    width,
    height,
    angle: el.angle ?? 0,
    shouldWrap,
    maxWidth
  };
}

/**
 * Compute final committed `TextElement` dimensions and coordinates for `finalText`.
 */
export function buildCommittedTextElement(
  initialEl: TextElement,
  finalText: string,
  elements: readonly WhiteboardElement[],
  registry: ElementRegistry,
  measureText: MeasureEnv['measureText']
): TextElement {
  const lineHeightPx = initialEl.fontSize * initialEl.lineHeight;
  const env: MeasureEnv = { measureText };

  if (initialEl.containerId !== undefined) {
    const container = elements.find(item => item.id === initialEl.containerId);
    const containerDef = container ? registry.get(container.type) : undefined;

    if (initialEl.labelPosition !== undefined && container && hasLinearPoints(container)) {
      const maxWidth = !initialEl.autoResize && initialEl.width > 0 ? initialEl.width : undefined;
      const measured = measureText({
        text: finalText,
        font: initialEl.font,
        fontSize: initialEl.fontSize,
        lineHeight: initialEl.lineHeight,
        maxWidth
      });
      const anchor = computeArrowPointAtPosition(
        getRenderedLinearPoints(container),
        { x: container.x, y: container.y },
        initialEl.labelPosition
      );
      const width = Math.max(1, maxWidth ?? measured.width);
      const height = Math.max(lineHeightPx, measured.height);
      return roundElementCoords({
        ...initialEl,
        text: finalText,
        x: anchor.x - width / 2,
        y: anchor.y - height / 2,
        width,
        height
      });
    }

    if (container) {
      const updated = { ...initialEl, text: finalText };
      const layout = computeContainerLabelLayout(updated, container, containerDef, env);
      const containerAngle = container.angle ?? 0;
      const labelHeight = Math.max(lineHeightPx, layout.bounds.height);
      const pos = rotateLabelBoxAroundContainer(
        {
          x: layout.bounds.x,
          y: layout.bounds.y,
          width: layout.bounds.width,
          height: labelHeight
        },
        { x: container.x, y: container.y, width: container.width, height: container.height },
        containerAngle
      );
      return roundElementCoords({
        ...updated,
        x: pos.x,
        y: pos.y,
        width: layout.bounds.width,
        height: labelHeight,
        angle: containerAngle
      });
    }
  }

  const maxWidth = !initialEl.autoResize && initialEl.width > 0 ? initialEl.width : undefined;
  const measured = measureText({
    text: finalText,
    font: initialEl.font,
    fontSize: initialEl.fontSize,
    lineHeight: initialEl.lineHeight,
    maxWidth
  });
  const width = initialEl.autoResize ? Math.max(1, measured.width) : initialEl.width;
  const height = Math.max(lineHeightPx, measured.height);

  let x = initialEl.x;
  if (initialEl.autoResize && initialEl.width > 0) {
    if (initialEl.align === 'center') {
      x = initialEl.x + (initialEl.width - width) / 2;
    } else if (initialEl.align === 'right') {
      x = initialEl.x + initialEl.width - width;
    }
  }

  return roundElementCoords({
    ...initialEl,
    text: finalText,
    x,
    width,
    height
  });
}
