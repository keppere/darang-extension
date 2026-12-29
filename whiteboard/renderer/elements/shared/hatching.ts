import type { Options } from 'roughjs/bin/core';
import type { RoughGenerator } from 'roughjs/bin/generator';
import type { PointTuple } from '@ext/whiteboard/shared/format';
import type { RoughDrawable, RoughOp } from '@ext/whiteboard/renderer/core/drawOps';

const CURVE_STEPS = 8;
/** roughjs draws an ellipse on past its start by two curves; they would cross the outline. */
const ELLIPSE_OVERLAP_CURVES = 2;

interface HandDrawnLine {
  readonly start: PointTuple;
  readonly curves: RoughOp[];
}

function readLines(ops: readonly RoughOp[]): HandDrawnLine[] {
  const lines: HandDrawnLine[] = [];
  for (const op of ops) {
    if (op.op === 'move') lines.push({ start: [op.data[0], op.data[1]], curves: [] });
    else if (op.op === 'bcurveTo') lines.at(-1)?.curves.push(op);
  }
  return lines;
}

function pointsAlong(line: HandDrawnLine): PointTuple[] {
  const points: PointTuple[] = [line.start];
  let [x, y] = line.start;
  for (const { data } of line.curves) {
    const [c1x, c1y, c2x, c2y, endX, endY] = data;
    for (let step = 1; step <= CURVE_STEPS; step += 1) {
      const t = step / CURVE_STEPS;
      const u = 1 - t;
      const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      points.push([a * x + b * c1x + c * c2x + d * endX, a * y + b * c1y + c * c2y + d * endY]);
    }
    [x, y] = [endX, endY];
  }
  return points;
}

/** The closed line a hand-drawn outline follows: the first of its two passes when it is drawn twice. */
export function outlinePolygon(outline: RoughDrawable, isDrawnTwice: boolean): PointTuple[] {
  const lines = readLines(outline.sets.flatMap(set => (set.type === 'path' ? set.ops : [])));
  if (outline.shape === 'ellipse') {
    if (lines.length === 0) return [];
    const { start, curves } = lines[0];
    return pointsAlong({ start, curves: curves.slice(0, -ELLIPSE_OVERLAP_CURVES) });
  }
  // Every other shape is drawn side by side, each side twice before the next one.
  return lines.filter((_, index) => !isDrawnTwice || index % 2 === 0).flatMap(pointsAlong);
}

export function isInsidePolygon([x, y]: PointTuple, polygon: readonly PointTuple[]): boolean {
  let isInside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) isInside = !isInside;
  }
  return isInside;
}

function rotate([x, y]: PointTuple, radians: number): PointTuple {
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  return [x * cos - y * sin, x * sin + y * cos];
}

/** The parts of parallel lines, `gap` apart, that lie inside the polygon. */
export function hachureLines(
  polygon: readonly PointTuple[],
  gap: number,
  radians: number
): Array<readonly [PointTuple, PointTuple]> {
  const turned = polygon.map(point => rotate(point, -radians));
  const heights = turned.map(([, y]) => y);
  const bottom = Math.max(...heights);
  const lines: Array<readonly [PointTuple, PointTuple]> = [];
  for (let y = Math.min(...heights) + gap / 2; y < bottom; y += gap) {
    const crossings: number[] = [];
    turned.forEach(([ax, ay], index) => {
      const [bx, by] = turned[(index + 1) % turned.length];
      if (ay > y !== by > y) crossings.push(ax + ((bx - ax) * (y - ay)) / (by - ay));
    });
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      lines.push([rotate([crossings[i], y], radians), rotate([crossings[i + 1], y], radians)]);
    }
  }
  return lines;
}

/** A line that bows out beside an edge is straightened: its ends are on the outline, so it is inside then. */
function straightenOutside(ops: readonly RoughOp[], polygon: readonly PointTuple[]): RoughOp[] {
  return readLines(ops).flatMap(line => {
    const start: RoughOp = { op: 'move', data: [...line.start] };
    const inner = pointsAlong(line).slice(1, -1);
    if (inner.every(point => isInsidePolygon(point, polygon))) return [start, ...line.curves];
    const end = line.curves.at(-1)?.data.slice(4) ?? line.start;
    return [start, { op: 'lineTo', data: [...end] }];
  });
}

const HACHURE_ANGLE = (-49 * Math.PI) / 180;
const MIN_HACHURE_GAP = 1;

/**
 * Hachure or cross-hatch for the inside of an outline as it was drawn, not of the exact shape it wobbles around. The lines
 * are placed here because roughjs lets them run past a curved edge by up to the distance between two of them.
 */
export function hatchOutline(
  generator: RoughGenerator,
  polygon: readonly PointTuple[],
  options: Options
): RoughOp[] {
  if (polygon.length < 3) return [];
  const gap = Math.max(MIN_HACHURE_GAP, options.hachureGap ?? 0);
  const angles =
    options.fillStyle === 'cross-hatch'
      ? [HACHURE_ANGLE, HACHURE_ANGLE + Math.PI / 2]
      : [HACHURE_ANGLE];
  const lines = angles.flatMap(angle => hachureLines(polygon, gap, angle));
  return lines.flatMap(([[x1, y1], [x2, y2]], index) => {
    const { sets } = generator.line(x1, y1, x2, y2, {
      ...options,
      seed: (options.seed ?? 0) + index + 1,
      disableMultiStroke: false,
      preserveVertices: true
    });
    return straightenOutside(
      sets.flatMap(set => set.ops),
      polygon
    );
  });
}
