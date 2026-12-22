import type {
  FillColorId,
  PointTuple,
  StrokeColorId,
  StrokeStyle,
  TextAlign,
  TextFont,
  TextVerticalAlign
} from '@ext/whiteboard/shared/format';
import type { Bounds } from './geometry';

export interface TextMeasureInput {
  text: string;
  font: TextFont;
  fontSize: number;
  lineHeight: number;
  /** Maximum line width in scene units when wrapping; undefined disables wrapping. */
  maxWidth?: number;
}

export interface TextLineMetrics {
  text: string;
  width: number;
}

export interface MeasuredText {
  width: number;
  height: number;
  lines: TextLineMetrics[];
}

/** Pure text-measurement capability injected into element layout/resize/draw without DOM access. */
export interface MeasureEnv {
  measureText(input: TextMeasureInput): MeasuredText;
}

/** Context supplied to `ElementDefinition.draw` in local element space. */
export interface DrawContext extends MeasureEnv {
  /** Label bounding box in the owning element's local space (used e.g. to punch arrow label gaps). */
  labelBox?: Bounds;
}

export type PathCommand =
  | { cmd: 'M'; x: number; y: number }
  | { cmd: 'L'; x: number; y: number }
  | { cmd: 'Q'; cx: number; cy: number; x: number; y: number }
  | { cmd: 'C'; c1x: number; c1y: number; c2x: number; c2y: number; x: number; y: number }
  | { cmd: 'Z' };

export type RoughOpType = 'move' | 'bcurveTo' | 'lineTo';
export type RoughOpSetType = 'path' | 'fillPath' | 'fillSketch';

export interface RoughOp {
  op: RoughOpType;
  data: number[];
}

export interface RoughOpSet {
  type: RoughOpSetType;
  ops: RoughOp[];
  size?: PointTuple;
  path?: string;
}

/** Structural match for a `roughjs` `Drawable`, decoupled from `roughjs` runtime imports. */
export interface RoughDrawable {
  shape: string;
  sets: RoughOpSet[];
}

export interface DrawPathOp {
  kind: 'path';
  commands: PathCommand[];
  stroke?: StrokeColorId;
  fill?: FillColorId;
  strokeWidth?: number;
  strokeStyle?: StrokeStyle;
  lineCap?: 'butt' | 'round' | 'square';
  lineJoin?: 'miter' | 'round' | 'bevel';
  opacity?: number;
}

export interface DrawContourOp {
  kind: 'contour';
  /** Closed polygon contour points `[x, y]` in local element space (e.g. from perfect-freehand). */
  points: readonly PointTuple[];
  color: StrokeColorId;
  opacity?: number;
}

export interface DrawRoughOp {
  kind: 'rough';
  drawable: RoughDrawable;
  stroke?: StrokeColorId;
  fill?: FillColorId;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  fillWeight?: number;
  opacity?: number;
}

export interface DrawClipOp {
  kind: 'clip';
  /** Clip region in local element space. */
  rect: Bounds;
  /** `exclude` punches a hole (e.g. behind an arrow label); `include` clips to `rect`. */
  mode: 'exclude' | 'include';
  radius?: number;
  ops: DrawOp[];
}

export interface DrawTextOp {
  kind: 'text';
  text: string;
  lines?: readonly string[];
  bounds: Bounds;
  color: StrokeColorId;
  font: TextFont;
  fontSize: number;
  lineHeight: number;
  align: TextAlign;
  verticalAlign: TextVerticalAlign;
  opacity?: number;
}

/**
 * Pure rendering instruction emitted by elements in local space and consumed by the
 * canvas painter, PNG exporter and SVG exporter. Colours are semantic ids, never hex/rgb.
 */
export type DrawOp = DrawPathOp | DrawContourOp | DrawRoughOp | DrawClipOp | DrawTextOp;

/** Collect all colour ids referenced across `ops`, including nested clip children. */
export function collectDrawOpColorIds(ops: readonly DrawOp[]): {
  strokes: StrokeColorId[];
  fills: FillColorId[];
} {
  const strokes = new Set<StrokeColorId>();
  const fills = new Set<FillColorId>();

  const visit = (list: readonly DrawOp[]): void => {
    for (const op of list) {
      switch (op.kind) {
        case 'path':
        case 'rough':
          if (op.stroke !== undefined) strokes.add(op.stroke);
          if (op.fill !== undefined) fills.add(op.fill);
          break;
        case 'contour':
        case 'text':
          strokes.add(op.color);
          break;
        case 'clip':
          visit(op.ops);
          break;
        default: {
          const exhaustive: never = op;
          throw new Error(`Unsupported DrawOp kind: ${String(exhaustive)}`);
        }
      }
    }
  };

  visit(ops);
  return { strokes: Array.from(strokes), fills: Array.from(fills) };
}
