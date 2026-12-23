/**
 * Saved JSON format types and constants for Darang whiteboards.
 * Pure TypeScript, shared by the Electron main process and the renderer.
 */

export const WHITEBOARD_SCENE_TYPE = 'darang-whiteboard' as const;
export const WHITEBOARD_FORMAT_VERSION = 1 as const;

export const STROKE_COLOR_IDS = [
  'default',
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red'
] as const;

export type StrokeColorId = (typeof STROKE_COLOR_IDS)[number];

export const FILL_COLOR_IDS = ['transparent', ...STROKE_COLOR_IDS] as const;

export type FillColorId = (typeof FILL_COLOR_IDS)[number];

export const FILL_STYLES = ['solid', 'hachure', 'cross-hatch'] as const;
export type FillStyle = (typeof FILL_STYLES)[number];

export const STROKE_STYLES = ['solid', 'dashed', 'dotted'] as const;
export type StrokeStyle = (typeof STROKE_STYLES)[number];

/** 0 = Clean, 1 = Sketch, 2 = Cartoon. */
export const ROUGHNESS_LEVELS = [0, 1, 2] as const;
export type Roughness = (typeof ROUGHNESS_LEVELS)[number];

export const CORNER_STYLES = ['sharp', 'round'] as const;
export type CornerStyle = (typeof CORNER_STYLES)[number];

export const ARROWHEADS = ['none', 'arrow'] as const;
export type Arrowhead = (typeof ARROWHEADS)[number];

/** How a `line` or `arrow` runs between its points. A missing `pathType` means `sharp`. */
export const LINEAR_PATH_TYPES = ['sharp', 'curved', 'elbow'] as const;
export type LinearPathType = (typeof LINEAR_PATH_TYPES)[number];

export const TEXT_FONTS = ['normal', 'hand'] as const;
export type TextFont = (typeof TEXT_FONTS)[number];

export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

export const TEXT_VERTICAL_ALIGNS = ['top', 'middle', 'bottom'] as const;
export type TextVerticalAlign = (typeof TEXT_VERTICAL_ALIGNS)[number];

export const BINDING_MODES = ['orbit', 'inside'] as const;
export type BindingMode = (typeof BINDING_MODES)[number];

export const BINDING_AXES = ['horizontal', 'vertical'] as const;
export type BindingAxis = (typeof BINDING_AXES)[number];

export const KNOWN_ELEMENT_TYPES = [
  'rectangle',
  'diamond',
  'ellipse',
  'triangle',
  'line',
  'arrow',
  'draw',
  'text'
] as const;

export type KnownElementType = (typeof KNOWN_ELEMENT_TYPES)[number];

export type PointTuple = [number, number];

export interface ElementStyle {
  stroke: StrokeColorId;
  fill: FillColorId;
  fillStyle: FillStyle;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  roughness: Roughness;
  corners: CornerStyle;
}

export const DEFAULT_ELEMENT_STYLE: ElementStyle = {
  stroke: 'default',
  fill: 'transparent',
  fillStyle: 'hachure',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  corners: 'round'
};

export interface ElementBinding {
  elementId: string;
  /** Normalised [0..1, 0..1] coordinate inside the target's unrotated bounding box. */
  anchor: PointTuple;
  mode: BindingMode;
  /** World-space direction an elbow arrow leaves this target; omitted falls back to dominant axis. */
  axis?: BindingAxis;
}

export interface BaseElement {
  id: string;
  type: string;
  /** Unrotated bounding box in scene coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Radians around the box centre. Always 0 for `line` and `arrow`, whose points are rotated instead. */
  angle: number;
  /** Deterministic PRNG seed for hand-drawn strokes. */
  seed: number;
  /** Group membership ids, innermost group first. */
  groupIds: string[];
  style: ElementStyle;
}

export interface RectangleElement extends BaseElement {
  type: 'rectangle';
}

export interface DiamondElement extends BaseElement {
  type: 'diamond';
}

export interface EllipseElement extends BaseElement {
  type: 'ellipse';
}

export interface TriangleElement extends BaseElement {
  type: 'triangle';
}

export interface LineElement extends BaseElement {
  type: 'line';
  /** Points relative to the element box origin (x, y): `[start, end]` or `[start, bend, end]`. */
  points: PointTuple[];
  pathType?: LinearPathType;
}

export interface ArrowElement extends BaseElement {
  type: 'arrow';
  /** Points relative to the element box origin (x, y). */
  points: PointTuple[];
  startBinding?: ElementBinding;
  endBinding?: ElementBinding;
  startHead: Arrowhead;
  endHead: Arrowhead;
  pathType?: LinearPathType;
}

export interface DrawElement extends BaseElement {
  type: 'draw';
  /** Points relative to the element box origin (x, y). */
  points: PointTuple[];
  pressures?: number[];
}

export interface TextElement extends BaseElement {
  type: 'text';
  text: string;
  font: TextFont;
  fontSize: number;
  lineHeight: number;
  align: TextAlign;
  verticalAlign: TextVerticalAlign;
  autoResize: boolean;
  containerId?: string;
  /** Normalised position 0..1 along a bound arrow. */
  labelPosition?: number;
}

/** Preserved whole when loading an element whose type is not supported by this build. */
export interface UnknownElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  seed?: number;
  groupIds?: string[];
  style?: ElementStyle | Record<string, unknown>;
}

export type KnownWhiteboardElement =
  | RectangleElement
  | DiamondElement
  | EllipseElement
  | TriangleElement
  | LineElement
  | ArrowElement
  | DrawElement
  | TextElement;

export type WhiteboardElement = KnownWhiteboardElement | UnknownElement;

export interface WhiteboardScene {
  type: typeof WHITEBOARD_SCENE_TYPE;
  version: number;
  /** Ordered back to front (array index is the layer order). */
  elements: WhiteboardElement[];
}

export function isStrokeColorId(value: unknown): value is StrokeColorId {
  return typeof value === 'string' && (STROKE_COLOR_IDS as readonly string[]).includes(value);
}

export function isFillColorId(value: unknown): value is FillColorId {
  return typeof value === 'string' && (FILL_COLOR_IDS as readonly string[]).includes(value);
}

export function isKnownElementType(value: unknown): value is KnownElementType {
  return typeof value === 'string' && (KNOWN_ELEMENT_TYPES as readonly string[]).includes(value);
}

export function isKnownElement(element: WhiteboardElement): element is KnownWhiteboardElement {
  return isKnownElementType(element.type);
}

export function createEmptyScene(): WhiteboardScene {
  return {
    type: WHITEBOARD_SCENE_TYPE,
    version: WHITEBOARD_FORMAT_VERSION,
    elements: []
  };
}
