import type {
  Arrowhead,
  BaseElement,
  ElementBinding,
  ElementStyle,
  LinearPathType,
  PointTuple,
  TextAlign,
  TextFont,
  TextVerticalAlign
} from '@ext/whiteboard/shared/format';
import type { DrawContext, DrawOp, MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type { Bounds, Outline, Point } from '@ext/whiteboard/renderer/core/geometry';

export const STYLE_KEYS = [
  'stroke',
  'fill',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'corners',
  'pathType',
  'startHead',
  'endHead',
  'font',
  'fontSize',
  'align',
  'verticalAlign'
] as const;

export type StyleKey = (typeof STYLE_KEYS)[number];

export type ElementHandles = 'box' | 'endpoints';

export interface ElementCapabilities {
  readonly styles: readonly StyleKey[];
  readonly bindable: boolean;
  readonly labelable: boolean;
  readonly handles: ElementHandles;
}

export interface CreateInput {
  id: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  seed?: number;
  style?: Partial<ElementStyle>;
  points?: readonly PointTuple[];
  text?: string;
  font?: TextFont;
  fontSize?: number;
  lineHeight?: number;
  align?: TextAlign;
  verticalAlign?: TextVerticalAlign;
  autoResize?: boolean;
  containerId?: string;
  labelPosition?: number;
  pathType?: LinearPathType;
  startHead?: Arrowhead;
  endHead?: Arrowhead;
  startBinding?: ElementBinding;
  endBinding?: ElementBinding;
}

export type BoxHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type EndpointHandle = 'start' | 'end';

export type ResizeChange =
  | {
      kind: 'box';
      /** Target unrotated bounding box in scene coordinates. */
      bounds: Bounds;
      handle: BoxHandle;
      preserveAspect?: boolean;
      fromCenter?: boolean;
    }
  | {
      kind: 'endpoint';
      handle: EndpointHandle;
      /** New endpoint position in scene coordinates. */
      point: Point;
      binding?: ElementBinding;
      snapAngle?: boolean;
    };

/**
 * Contract implemented once per element type and registered in `elementRegistry`.
 *
 * Coordinate conventions:
 * - `bounds(el)` and `hitTest(el, point, tolerance)` operate in **scene coordinates**.
 * - `outline(el)`, `textBox(el)` and `draw(el, ctx)` return geometry in **local element space**
 *   (`0..width, 0..height` relative to `(el.x, el.y)`).
 */
export interface ElementDefinition<E extends BaseElement = BaseElement> {
  readonly type: E['type'];
  readonly capabilities: ElementCapabilities;
  createDefault(input: CreateInput): E;
  /** Validate untrusted JSON object; preserves unknown keys, drops prototype keys, returns null if invalid. */
  parse(raw: unknown): E | null;
  bounds(el: E): Bounds;
  hitTest(el: E, point: Point, tolerance: number): boolean;
  outline?(el: E): Outline;
  textBox?(el: E): Bounds;
  resize(el: E, change: ResizeChange, env: MeasureEnv): E;
  draw(el: E, ctx: DrawContext): DrawOp[];
}
