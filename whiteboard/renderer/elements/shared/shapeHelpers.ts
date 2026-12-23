import {
  DEFAULT_ELEMENT_STYLE,
  type BaseElement,
  type CornerStyle
} from '@ext/whiteboard/shared/format';
import type { DrawOp, PathCommand } from '@ext/whiteboard/renderer/core/drawOps';
import {
  boundsCenter,
  distanceBetween,
  distanceToSegment,
  normalizeBounds,
  rotatedBounds,
  toLocalPoint,
  type Bounds,
  type Point
} from '@ext/whiteboard/renderer/core/geometry';
import type { BoxHandle, CreateInput, ResizeChange } from '@ext/whiteboard/renderer/elements/types';

export const BOUND_TEXT_PADDING = 8;
export const DEFAULT_ADAPTIVE_RADIUS = 32;
export const DEFAULT_PROPORTIONAL_RADIUS = 0.25;

/** Clean `-0` to `0`. */
export function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

/** Adaptive corner radius matching Excalidraw's roundness sizing for sharp vs rounded shapes. */
export function getCornerRadius(extent: number, corners: CornerStyle): number {
  if (corners === 'sharp' || extent <= 0) return 0;
  return Math.min(DEFAULT_ADAPTIVE_RADIUS, extent * DEFAULT_PROPORTIONAL_RADIUS);
}

/** Build the common `BaseElement` fields from `CreateInput`. */
export function createBaseFields(
  type: string,
  input: CreateInput,
  defaultWidth: number,
  defaultHeight: number
): BaseElement {
  return {
    id: input.id,
    type,
    x: cleanZero(input.x),
    y: cleanZero(input.y),
    width: cleanZero(Math.max(0, input.width ?? defaultWidth)),
    height: cleanZero(Math.max(0, input.height ?? defaultHeight)),
    angle: 0,
    seed: input.seed ?? 1,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, ...input.style }
  };
}

/** Scene-space AABB for any element storing unrotated `(x, y, width, height)` + `angle`. */
export function getElementBoxBounds(
  el: Pick<BaseElement, 'x' | 'y' | 'width' | 'height' | 'angle'>
): Bounds {
  return rotatedBounds({ x: el.x, y: el.y, width: el.width, height: el.height }, el.angle);
}

/** Convert a scene-space point into local `(0..width, 0..height)` space. */
export function worldToElementLocal(
  el: Pick<BaseElement, 'x' | 'y' | 'width' | 'height' | 'angle'>,
  worldPoint: Point
): Point {
  return toLocalPoint(
    worldPoint,
    { x: el.x, y: el.y, width: el.width, height: el.height },
    el.angle
  );
}

/**
 * Compute a centred, padded local `textBox` inside `(0..totalWidth, 0..totalHeight)`,
 * clamped so bounds remain valid and non-negative even for very small shapes.
 */
export function insetCenteredTextBox(
  totalWidth: number,
  totalHeight: number,
  innerWidth: number,
  innerHeight: number,
  padding = BOUND_TEXT_PADDING
): Bounds {
  const width = Math.max(0, innerWidth - padding * 2);
  const height = Math.max(0, innerHeight - padding * 2);
  return {
    x: cleanZero((totalWidth - width) / 2),
    y: cleanZero((totalHeight - height) / 2),
    width: cleanZero(width),
    height: cleanZero(height)
  };
}

function hasLeftEdge(handle: BoxHandle): boolean {
  return handle === 'nw' || handle === 'w' || handle === 'sw';
}

function hasRightEdge(handle: BoxHandle): boolean {
  return handle === 'ne' || handle === 'e' || handle === 'se';
}

function hasTopEdge(handle: BoxHandle): boolean {
  return handle === 'nw' || handle === 'n' || handle === 'ne';
}

function hasBottomEdge(handle: BoxHandle): boolean {
  return handle === 'sw' || handle === 's' || handle === 'se';
}

function isCornerHandle(handle: BoxHandle): boolean {
  return handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
}

function resolveAspectDimensions(
  elWidth: number,
  elHeight: number,
  rawWidth: number,
  rawHeight: number,
  handle: BoxHandle
): { width: number; height: number } {
  const absW = Math.abs(rawWidth);
  const absH = Math.abs(rawHeight);
  const aspect = elWidth > 0 && elHeight > 0 ? elWidth / elHeight : 1;

  if (isCornerHandle(handle)) {
    if (elWidth > 0 && elHeight > 0) {
      const scale = Math.max(absW / elWidth, absH / elHeight);
      return { width: elWidth * scale, height: elHeight * scale };
    }
    const side = Math.max(absW, absH);
    return { width: side, height: side };
  }

  if (handle === 'n' || handle === 's') {
    return { width: absH * aspect, height: absH };
  }

  return { width: absW, height: absW / aspect };
}

export interface ComputedBoxResize {
  bounds: Bounds;
  flippedX: boolean;
  flippedY: boolean;
}

/**
 * Resolve a `kind: 'box'` resize change against `elBounds`, handling:
 * - negative `width`/`height` flips
 * - `fromCenter` symmetric scaling around the original element centre
 * - `preserveAspect` locked aspect ratio anchored on the opposite edge/corner or centre
 */
export function computeBoxResize(
  elBounds: Bounds,
  change: Extract<ResizeChange, { kind: 'box' }>
): ComputedBoxResize {
  const { bounds: inputBounds, handle, preserveAspect = false, fromCenter = false } = change;

  if (fromCenter) {
    const center = boundsCenter(elBounds);
    let rawW = elBounds.width;
    if (hasRightEdge(handle)) {
      rawW = (inputBounds.x + inputBounds.width - center.x) * 2;
    } else if (hasLeftEdge(handle)) {
      rawW = (center.x - inputBounds.x) * 2;
    }

    let rawH = elBounds.height;
    if (hasBottomEdge(handle)) {
      rawH = (inputBounds.y + inputBounds.height - center.y) * 2;
    } else if (hasTopEdge(handle)) {
      rawH = (center.y - inputBounds.y) * 2;
    }

    const flippedX = rawW < 0;
    const flippedY = rawH < 0;
    const sized = preserveAspect
      ? resolveAspectDimensions(elBounds.width, elBounds.height, rawW, rawH, handle)
      : { width: Math.abs(rawW), height: Math.abs(rawH) };

    return {
      bounds: {
        x: cleanZero(center.x - sized.width / 2),
        y: cleanZero(center.y - sized.height / 2),
        width: cleanZero(sized.width),
        height: cleanZero(sized.height)
      },
      flippedX,
      flippedY
    };
  }

  const flippedX = inputBounds.width < 0;
  const flippedY = inputBounds.height < 0;

  if (!preserveAspect) {
    const normalized = normalizeBounds(
      inputBounds.x,
      inputBounds.y,
      inputBounds.x + inputBounds.width,
      inputBounds.y + inputBounds.height
    );
    return {
      bounds: {
        x: cleanZero(normalized.x),
        y: cleanZero(normalized.y),
        width: cleanZero(normalized.width),
        height: cleanZero(normalized.height)
      },
      flippedX,
      flippedY
    };
  }

  const sized = resolveAspectDimensions(
    elBounds.width,
    elBounds.height,
    inputBounds.width,
    inputBounds.height,
    handle
  );

  let x1: number;
  let x2: number;
  if (hasRightEdge(handle)) {
    const fixedX = inputBounds.x;
    const dirX = flippedX ? -1 : 1;
    x1 = fixedX;
    x2 = fixedX + dirX * sized.width;
  } else if (hasLeftEdge(handle)) {
    const fixedX = inputBounds.x + inputBounds.width;
    const dirX = flippedX ? 1 : -1;
    x1 = fixedX;
    x2 = fixedX + dirX * sized.width;
  } else {
    const midX = inputBounds.x + inputBounds.width / 2;
    x1 = midX - sized.width / 2;
    x2 = midX + sized.width / 2;
  }

  let y1: number;
  let y2: number;
  if (hasBottomEdge(handle)) {
    const fixedY = inputBounds.y;
    const dirY = flippedY ? -1 : 1;
    y1 = fixedY;
    y2 = fixedY + dirY * sized.height;
  } else if (hasTopEdge(handle)) {
    const fixedY = inputBounds.y + inputBounds.height;
    const dirY = flippedY ? 1 : -1;
    y1 = fixedY;
    y2 = fixedY + dirY * sized.height;
  } else {
    const midY = inputBounds.y + inputBounds.height / 2;
    y1 = midY - sized.height / 2;
    y2 = midY + sized.height / 2;
  }

  const normalized = normalizeBounds(x1, y1, x2, y2);
  return {
    bounds: {
      x: cleanZero(normalized.x),
      y: cleanZero(normalized.y),
      width: cleanZero(normalized.width),
      height: cleanZero(normalized.height)
    },
    flippedX,
    flippedY
  };
}

/** Shared immutable box resize for simple geometric shapes (`rectangle`, `diamond`, `ellipse`). */
export function resizeSimpleBoxShape<E extends BaseElement>(el: E, change: ResizeChange): E {
  if (change.kind !== 'box') return el;
  const { bounds } = computeBoxResize(
    { x: el.x, y: el.y, width: el.width, height: el.height },
    change
  );
  return {
    ...el,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height
  };
}

/** Shortest distance from `p` to a quadratic Bezier curve `p0 -> cp -> p2`, sampled uniformly. */
export function distanceToQuadraticBezier(
  p: Point,
  p0: Point,
  cp: Point,
  p2: Point,
  steps = 12
): number {
  let prev = p0;
  let minDist = distanceBetween(p, p0);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const next: Point = {
      x: mt * mt * p0.x + 2 * mt * t * cp.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * cp.y + t * t * p2.y
    };
    const segDist = distanceToSegment(p, prev, next);
    if (segDist < minDist) minDist = segDist;
    prev = next;
  }
  return minDist;
}

/** Format `PathCommand[]` as an SVG path data string for `RoughGenerator.path()`. */
export function pathCommandsToSvgPath(commands: readonly PathCommand[]): string {
  const parts: string[] = [];
  for (const cmd of commands) {
    switch (cmd.cmd) {
      case 'M':
        parts.push(`M ${cmd.x} ${cmd.y}`);
        break;
      case 'L':
        parts.push(`L ${cmd.x} ${cmd.y}`);
        break;
      case 'Q':
        parts.push(`Q ${cmd.cx} ${cmd.cy} ${cmd.x} ${cmd.y}`);
        break;
      case 'C':
        parts.push(`C ${cmd.c1x} ${cmd.c1y} ${cmd.c2x} ${cmd.c2y} ${cmd.x} ${cmd.y}`);
        break;
      case 'Z':
        parts.push('Z');
        break;
    }
  }
  return parts.join(' ');
}

/** Wrap `ops` in an exclusion clip op when `labelBox` has non-zero dimensions. */
export function wrapWithLabelClip(ops: DrawOp[], labelBox?: Bounds): DrawOp[] {
  if (!labelBox || labelBox.width <= 0 || labelBox.height <= 0) {
    return ops;
  }
  return [
    {
      kind: 'clip',
      rect: { ...labelBox },
      mode: 'exclude',
      radius: 4,
      ops
    }
  ];
}
