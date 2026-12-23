import {
  DEFAULT_ELEMENT_STYLE,
  type ArrowElement,
  type DrawElement,
  type ElementBinding,
  type ElementStyle,
  type LineElement,
  type PointTuple,
  type TextElement,
  type WhiteboardElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';

const MAX_CONTEXT_ELEMENTS = 80;
const MAX_CONTEXT_JSON_CHARS = 10_000;
const DEFAULT_TEXT_FONT = 'hand';
const DEFAULT_TEXT_FONT_SIZE = 20;
const DEFAULT_TEXT_ALIGN = 'left';

interface CompactBinding {
  elementId: string;
  anchor: PointTuple;
}

interface CompactSceneBounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

interface CompactWhiteboardElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  groupIds?: string[];
  style?: Partial<ElementStyle>;
  label?: string;
  labelPosition?: number;
  text?: string;
  font?: string;
  fontSize?: number;
  align?: string;
  points?: PointTuple[];
  pointCount?: number;
  pathType?: string;
  startHead?: string;
  endHead?: string;
  startBinding?: CompactBinding;
  endBinding?: CompactBinding;
}

interface WhiteboardAiSceneSummary {
  elementCount: number;
  readOnly?: true;
  bounds: CompactSceneBounds;
  elements: CompactWhiteboardElement[];
  omittedCount?: number;
}

function roundInt(value: number): number {
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

function round3(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function roundPoints(points: readonly PointTuple[]): PointTuple[] {
  return points.map(([px, py]) => [roundInt(px), roundInt(py)]);
}

function compactBinding(binding: ElementBinding): CompactBinding {
  return {
    elementId: binding.elementId,
    anchor: [round3(binding.anchor[0]), round3(binding.anchor[1])]
  };
}

function isPlainStyle(style: WhiteboardElement['style']): style is ElementStyle {
  return typeof style === 'object' && style !== null && 'stroke' in style;
}

function diffStyle(style: WhiteboardElement['style']): Partial<ElementStyle> | undefined {
  if (!isPlainStyle(style)) return undefined;
  const diff: Partial<ElementStyle> = {};
  if (style.stroke !== DEFAULT_ELEMENT_STYLE.stroke) diff.stroke = style.stroke;
  if (style.fill !== DEFAULT_ELEMENT_STYLE.fill) diff.fill = style.fill;
  if (style.fillStyle !== DEFAULT_ELEMENT_STYLE.fillStyle) diff.fillStyle = style.fillStyle;
  if (style.strokeWidth !== DEFAULT_ELEMENT_STYLE.strokeWidth) diff.strokeWidth = style.strokeWidth;
  if (style.strokeStyle !== DEFAULT_ELEMENT_STYLE.strokeStyle) diff.strokeStyle = style.strokeStyle;
  if (style.roughness !== DEFAULT_ELEMENT_STYLE.roughness) diff.roughness = style.roughness;
  if (style.corners !== DEFAULT_ELEMENT_STYLE.corners) diff.corners = style.corners;
  return Object.keys(diff).length > 0 ? diff : undefined;
}

function isTextElement(el: WhiteboardElement): el is TextElement {
  return el.type === 'text' && 'text' in el && typeof el.text === 'string';
}

function isBoundLabel(
  el: WhiteboardElement,
  containerIds: ReadonlySet<string>
): el is TextElement & { containerId: string } {
  return (
    isTextElement(el) &&
    typeof el.containerId === 'string' &&
    el.containerId !== el.id &&
    containerIds.has(el.containerId)
  );
}

function computeBounds(elements: readonly WhiteboardElement[]): CompactSceneBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    if (el.x < minX) minX = el.x;
    if (el.y < minY) minY = el.y;
    if (el.x + el.width > maxX) maxX = el.x + el.width;
    if (el.y + el.height > maxY) maxY = el.y + el.height;
  }
  const rMinX = roundInt(minX);
  const rMinY = roundInt(minY);
  const rMaxX = roundInt(maxX);
  const rMaxY = roundInt(maxY);
  return {
    minX: rMinX,
    minY: rMinY,
    width: Math.max(0, rMaxX - rMinX),
    height: Math.max(0, rMaxY - rMinY)
  };
}

function compactElement(
  el: WhiteboardElement,
  boundLabel: TextElement | undefined
): CompactWhiteboardElement {
  const compact: CompactWhiteboardElement = {
    id: el.id,
    type: el.type,
    x: roundInt(el.x),
    y: roundInt(el.y),
    width: roundInt(el.width),
    height: roundInt(el.height)
  };

  if (typeof el.angle === 'number' && el.angle !== 0) {
    compact.angle = round3(el.angle);
  }
  if (Array.isArray(el.groupIds) && el.groupIds.length > 0) {
    compact.groupIds = [...el.groupIds];
  }
  const style = diffStyle(el.style);
  if (style) {
    compact.style = style;
  }

  if (
    el.type === 'rectangle' ||
    el.type === 'diamond' ||
    el.type === 'ellipse' ||
    el.type === 'triangle'
  ) {
    if (boundLabel && boundLabel.text.length > 0) {
      compact.label = boundLabel.text;
    }
    return compact;
  }

  if (el.type === 'arrow' && 'points' in el) {
    const arrow = el as ArrowElement;
    compact.points = roundPoints(arrow.points);
    if (arrow.pathType && arrow.pathType !== 'curved') compact.pathType = arrow.pathType;
    if (arrow.startHead !== 'none') compact.startHead = arrow.startHead;
    if (arrow.endHead !== 'arrow') compact.endHead = arrow.endHead;
    if (arrow.startBinding) compact.startBinding = compactBinding(arrow.startBinding);
    if (arrow.endBinding) compact.endBinding = compactBinding(arrow.endBinding);
    if (boundLabel && boundLabel.text.length > 0) {
      compact.label = boundLabel.text;
      if (boundLabel.labelPosition !== undefined && boundLabel.labelPosition !== 0.5) {
        compact.labelPosition = round3(boundLabel.labelPosition);
      }
    }
    return compact;
  }

  if (el.type === 'line' && 'points' in el) {
    const line = el as LineElement;
    compact.points = roundPoints(line.points);
    if (line.pathType && line.pathType !== 'curved') compact.pathType = line.pathType;
    return compact;
  }

  if (isTextElement(el)) {
    compact.text = el.text;
    if (el.font !== DEFAULT_TEXT_FONT) compact.font = el.font;
    if (el.fontSize !== DEFAULT_TEXT_FONT_SIZE) compact.fontSize = el.fontSize;
    if (el.align !== DEFAULT_TEXT_ALIGN) compact.align = el.align;
    return compact;
  }

  if (el.type === 'draw' && 'points' in el) {
    const draw = el as DrawElement;
    compact.pointCount = draw.points.length;
    return compact;
  }

  return compact;
}

/**
 * Summarize a whiteboard scene as compact JSON for the AI assistant:
 * folds bound labels onto their container shapes/arrows, strips default style properties,
 * omits raw freehand stroke points, and caps both element count and character budget.
 */
export function formatWhiteboardSceneForAi(
  scene: WhiteboardScene,
  options?: { readOnly?: boolean }
): string {
  if (scene.elements.length === 0) return '';

  const allIds = new Set(scene.elements.map(el => el.id));
  const labelsByContainer = new Map<string, TextElement>();
  const topLevel: WhiteboardElement[] = [];

  for (const el of scene.elements) {
    if (isBoundLabel(el, allIds)) {
      if (!labelsByContainer.has(el.containerId)) {
        labelsByContainer.set(el.containerId, el);
      }
      continue;
    }
    topLevel.push(el);
  }

  const bounds = computeBounds(topLevel.length > 0 ? topLevel : scene.elements);
  const compacted = topLevel
    .slice(0, MAX_CONTEXT_ELEMENTS)
    .map(el => compactElement(el, labelsByContainer.get(el.id)));

  const buildPayload = (items: CompactWhiteboardElement[]): WhiteboardAiSceneSummary => {
    const omittedCount = topLevel.length - items.length;
    return {
      elementCount: topLevel.length,
      ...(options?.readOnly ? { readOnly: true } : {}),
      bounds,
      elements: items,
      ...(omittedCount > 0 ? { omittedCount } : {})
    };
  };

  let serialized = JSON.stringify(buildPayload(compacted));
  while (serialized.length > MAX_CONTEXT_JSON_CHARS && compacted.length > 0) {
    compacted.pop();
    serialized = JSON.stringify(buildPayload(compacted));
  }

  return serialized;
}
