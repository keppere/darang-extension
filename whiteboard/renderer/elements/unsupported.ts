import {
  isKnownElement,
  type UnknownElement,
  type WhiteboardElement
} from '@ext/whiteboard/shared/format';
import type { DrawContext, DrawOp } from '@ext/whiteboard/renderer/core/drawOps';
import {
  boundsContainsPoint,
  rotatedBounds,
  toLocalPoint,
  type Bounds,
  type Point
} from '@ext/whiteboard/renderer/core/geometry';
import type { ElementRegistry } from './registry';

const PLACEHOLDER_LABEL = 'Unsupported element';
const PLACEHOLDER_FONT_SIZE = 12;
const PLACEHOLDER_LINE_HEIGHT = 1.2;
const PLACEHOLDER_PADDING = 4;
const MIN_PLACEHOLDER_LABEL_WIDTH = 48;
const MIN_PLACEHOLDER_LABEL_HEIGHT = 20;

/** Scene-space AABB for an element whose `type` is not registered in this build. */
export function getUnsupportedElementBounds(el: UnknownElement): Bounds {
  return rotatedBounds({ x: el.x, y: el.y, width: el.width, height: el.height }, el.angle ?? 0);
}

/** Hit-test an unsupported element's bounding box (supports read-only selection/inspection). */
export function hitTestUnsupportedElement(
  el: UnknownElement,
  point: Point,
  tolerance: number
): boolean {
  const box: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
  const local = toLocalPoint(point, box, el.angle ?? 0);
  return boundsContainsPoint({ x: 0, y: 0, width: el.width, height: el.height }, local, tolerance);
}

/** Render a dashed placeholder box with an "Unsupported element" label in local element space. */
export function drawUnsupportedElement(el: UnknownElement): DrawOp[] {
  const w = Math.max(0, el.width);
  const h = Math.max(0, el.height);
  const pad = Math.min(PLACEHOLDER_PADDING, w / 2, h / 2);

  const ops: DrawOp[] = [
    {
      kind: 'path',
      commands: [
        { cmd: 'M', x: 0, y: 0 },
        { cmd: 'L', x: w, y: 0 },
        { cmd: 'L', x: w, y: h },
        { cmd: 'L', x: 0, y: h },
        { cmd: 'Z' }
      ],
      stroke: 'gray',
      fill: 'transparent',
      strokeWidth: 1.5,
      strokeStyle: 'dashed',
      lineCap: 'round',
      lineJoin: 'round'
    }
  ];

  if (w >= MIN_PLACEHOLDER_LABEL_WIDTH && h >= MIN_PLACEHOLDER_LABEL_HEIGHT) {
    ops.push({
      kind: 'text',
      text: PLACEHOLDER_LABEL,
      lines: [PLACEHOLDER_LABEL],
      bounds: {
        x: pad,
        y: pad,
        width: Math.max(0, w - pad * 2),
        height: Math.max(0, h - pad * 2)
      },
      color: 'gray',
      font: 'normal',
      fontSize: PLACEHOLDER_FONT_SIZE,
      lineHeight: PLACEHOLDER_LINE_HEIGHT,
      align: 'center',
      verticalAlign: 'middle'
    });
  }

  return ops;
}

/**
 * Draw `el` via its registered `ElementDefinition`, falling back to `drawUnsupportedElement`
 * when `el.type` is unknown to `registry`.
 */
export function drawElementOrPlaceholder(
  registry: ElementRegistry,
  el: WhiteboardElement,
  ctx: DrawContext
): DrawOp[] {
  const def = registry.get(el.type);
  if (!def) {
    return drawUnsupportedElement(el);
  }
  if (isKnownElement(el)) {
    return def.draw(el, ctx);
  }
  const parsed = def.parse(el);
  return parsed ? def.draw(parsed, ctx) : drawUnsupportedElement(el);
}
