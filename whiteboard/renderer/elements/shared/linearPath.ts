import type {
  BaseElement,
  BindingAxis,
  ElementBinding,
  LinearPathType,
  PointTuple
} from '@ext/whiteboard/shared/format';
import type { PathCommand } from '@ext/whiteboard/renderer/core/drawOps';
import {
  boundsFromPoints,
  distanceBetween,
  distanceToSegment,
  lerpPoint,
  midpoint,
  pointFromTuple,
  toWorldPoint,
  type Bounds,
  type Point
} from '@ext/whiteboard/renderer/core/geometry';

const COORD_EPSILON = 1e-6;
const CURVE_FLATNESS_TOLERANCE = 0.15;
const MAX_CURVE_SUBDIV_DEPTH = 6;
const TANGENT_PROBE_LENGTH = 10;

export interface LinearPathElement {
  points: readonly PointTuple[];
  pathType?: LinearPathType;
  startBinding?: ElementBinding;
  endBinding?: ElementBinding;
}

export interface CubicBezierSegment {
  start: Point;
  c1: Point;
  c2: Point;
  end: Point;
}

export interface ElbowAxisInfo {
  start: Point;
  end: Point;
  dominantAxis: BindingAxis;
  startDir: BindingAxis;
  endDir: BindingAxis;
}

export interface EndpointTangent {
  tip: Point;
  adjacent: Point;
}

export interface LinearEndpointTangents {
  totalLength: number;
  start: EndpointTangent | null;
  end: EndpointTangent | null;
}

export function resolveLinearPathType(el: Pick<LinearPathElement, 'pathType'>): LinearPathType {
  return el.pathType ?? 'sharp';
}

export function dedupeConsecutivePoints(
  points: readonly PointTuple[],
  eps = COORD_EPSILON
): PointTuple[] {
  if (points.length === 0) return [];
  const out: PointTuple[] = [[points[0][0], points[0][1]]];
  for (let i = 1; i < points.length; i += 1) {
    const prev = out[out.length - 1];
    const curr = points[i];
    if (Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) > eps) {
      out.push([curr[0], curr[1]]);
    }
  }
  return out;
}

/**
 * Compute centripetal (alpha = 0.5) cubic Bezier segments with natural end conditions
 * through 3+ distinct points. Passes exactly through every control point without loops
 * or overshoot even when the bend point sits very close to an endpoint.
 */
export function computeCurvedCubicSegments(points: readonly PointTuple[]): CubicBezierSegment[] {
  const deduped = dedupeConsecutivePoints(points);
  if (deduped.length < 3) return [];

  const pts = deduped.map(pointFromTuple);
  const n = pts.length;
  const dt: number[] = [0];
  for (let i = 1; i < n; i += 1) {
    dt.push(Math.sqrt(distanceBetween(pts[i - 1], pts[i])));
  }

  const velocities: Point[] = new Array<Point>(n);
  for (let i = 1; i < n - 1; i += 1) {
    const dtPrev = dt[i];
    const dtNext = dt[i + 1];
    const sum = dtPrev + dtNext;
    const wPrev = dtNext / sum;
    const wNext = dtPrev / sum;
    velocities[i] = {
      x:
        wPrev * ((pts[i].x - pts[i - 1].x) / dtPrev) + wNext * ((pts[i + 1].x - pts[i].x) / dtNext),
      y: wPrev * ((pts[i].y - pts[i - 1].y) / dtPrev) + wNext * ((pts[i + 1].y - pts[i].y) / dtNext)
    };
  }

  velocities[0] = {
    x: 1.5 * ((pts[1].x - pts[0].x) / dt[1]) - 0.5 * velocities[1].x,
    y: 1.5 * ((pts[1].y - pts[0].y) / dt[1]) - 0.5 * velocities[1].y
  };
  velocities[n - 1] = {
    x: 1.5 * ((pts[n - 1].x - pts[n - 2].x) / dt[n - 1]) - 0.5 * velocities[n - 2].x,
    y: 1.5 * ((pts[n - 1].y - pts[n - 2].y) / dt[n - 1]) - 0.5 * velocities[n - 2].y
  };

  const segments: CubicBezierSegment[] = [];
  for (let i = 1; i < n; i += 1) {
    const factor = dt[i] / 3;
    const start = pts[i - 1];
    const end = pts[i];
    segments.push({
      start,
      c1: { x: start.x + velocities[i - 1].x * factor, y: start.y + velocities[i - 1].y * factor },
      c2: { x: end.x - velocities[i].x * factor, y: end.y - velocities[i].y * factor },
      end
    });
  }
  return segments;
}

export function getLinearCubicSegments(
  el: Pick<LinearPathElement, 'points' | 'pathType'>
): CubicBezierSegment[] {
  if (resolveLinearPathType(el) !== 'curved') return [];
  return computeCurvedCubicSegments(el.points);
}

export function cubicSegmentsToPathCommands(
  segments: readonly CubicBezierSegment[]
): PathCommand[] {
  if (segments.length === 0) return [];
  const commands: PathCommand[] = [{ cmd: 'M', x: segments[0].start.x, y: segments[0].start.y }];
  for (const seg of segments) {
    commands.push({
      cmd: 'C',
      c1x: seg.c1.x,
      c1y: seg.c1.y,
      c2x: seg.c2.x,
      c2y: seg.c2.y,
      x: seg.end.x,
      y: seg.end.y
    });
  }
  return commands;
}

function subdivideCubicSegment(
  seg: CubicBezierSegment,
  flatnessTolerance: number,
  depth: number,
  out: PointTuple[]
): void {
  const err1 = distanceToSegment(seg.c1, seg.start, seg.end);
  const err2 = distanceToSegment(seg.c2, seg.start, seg.end);
  if (depth >= MAX_CURVE_SUBDIV_DEPTH || Math.max(err1, err2) <= flatnessTolerance) {
    out.push([seg.end.x, seg.end.y]);
    return;
  }

  const p01 = midpoint(seg.start, seg.c1);
  const p12 = midpoint(seg.c1, seg.c2);
  const p23 = midpoint(seg.c2, seg.end);
  const p012 = midpoint(p01, p12);
  const p123 = midpoint(p12, p23);
  const mid = midpoint(p012, p123);

  subdivideCubicSegment(
    { start: seg.start, c1: p01, c2: p012, end: mid },
    flatnessTolerance,
    depth + 1,
    out
  );
  subdivideCubicSegment(
    { start: mid, c1: p123, c2: p23, end: seg.end },
    flatnessTolerance,
    depth + 1,
    out
  );
}

export function sampleCubicSegments(
  segments: readonly CubicBezierSegment[],
  flatnessTolerance = CURVE_FLATNESS_TOLERANCE
): PointTuple[] {
  if (segments.length === 0) return [];
  const raw: PointTuple[] = [[segments[0].start.x, segments[0].start.y]];
  for (const seg of segments) {
    subdivideCubicSegment(seg, flatnessTolerance, 0, raw);
  }
  return dedupeConsecutivePoints(raw);
}

export function getElbowAxisInfo(el: LinearPathElement): ElbowAxisInfo {
  const start = el.points.length > 0 ? pointFromTuple(el.points[0]) : { x: 0, y: 0 };
  const end =
    el.points.length > 0 ? pointFromTuple(el.points[el.points.length - 1]) : { x: 0, y: 0 };
  const dominantAxis: BindingAxis =
    Math.abs(end.x - start.x) >= Math.abs(end.y - start.y) ? 'horizontal' : 'vertical';
  return {
    start,
    end,
    dominantAxis,
    startDir: el.startBinding?.axis ?? dominantAxis,
    endDir: el.endBinding?.axis ?? dominantAxis
  };
}

export function simplifyOrthogonalPolyline(
  raw: readonly PointTuple[],
  eps = COORD_EPSILON
): PointTuple[] {
  let pts = dedupeConsecutivePoints(raw, eps);
  let i = 0;
  while (i + 2 < pts.length) {
    const a = pts[i];
    const b = pts[i + 1];
    const c = pts[i + 2];
    const sameX = Math.abs(a[0] - b[0]) <= eps && Math.abs(b[0] - c[0]) <= eps;
    const sameY = Math.abs(a[1] - b[1]) <= eps && Math.abs(b[1] - c[1]) <= eps;
    if (sameX || sameY) {
      pts.splice(i + 1, 1);
      if (i > 0) i -= 1;
    } else {
      i += 1;
    }
  }
  pts = dedupeConsecutivePoints(pts, eps);
  return pts;
}

function chooseElbowCornerAxis(
  index: number,
  pairCount: number,
  dx: number,
  dy: number,
  prevAxis: BindingAxis | undefined,
  startAxis: BindingAxis | undefined,
  endAxis: BindingAxis | undefined
): BindingAxis {
  if (index === 0) {
    return startAxis ?? (Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical');
  }
  if (index === pairCount - 1 && endAxis !== undefined) {
    return endAxis === 'horizontal' ? 'vertical' : 'horizontal';
  }
  if (prevAxis !== undefined) {
    return prevAxis === 'horizontal' ? 'vertical' : 'horizontal';
  }
  return Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
}

export function computeElbowPoints(el: LinearPathElement): PointTuple[] {
  if (el.points.length === 0) return [];
  if (el.points.length === 1) return [[el.points[0][0], el.points[0][1]]];

  const pts = dedupeConsecutivePoints(el.points);
  if (pts.length < 2) return pts;

  const { start, end, startDir, endDir } = getElbowAxisInfo(el);
  let raw: PointTuple[];

  if (pts.length === 2) {
    if (startDir === 'horizontal' && endDir === 'horizontal') {
      const midX = (start.x + end.x) / 2;
      raw = [
        [start.x, start.y],
        [midX, start.y],
        [midX, end.y],
        [end.x, end.y]
      ];
    } else if (startDir === 'vertical' && endDir === 'vertical') {
      const midY = (start.y + end.y) / 2;
      raw = [
        [start.x, start.y],
        [start.x, midY],
        [end.x, midY],
        [end.x, end.y]
      ];
    } else if (startDir === 'horizontal') {
      raw = [
        [start.x, start.y],
        [end.x, start.y],
        [end.x, end.y]
      ];
    } else {
      raw = [
        [start.x, start.y],
        [start.x, end.y],
        [end.x, end.y]
      ];
    }
  } else {
    raw = [[pts[0][0], pts[0][1]]];
    const pairCount = pts.length - 1;
    let prevAxis: BindingAxis | undefined;

    for (let i = 0; i < pairCount; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];

      if (Math.abs(dy) <= COORD_EPSILON) {
        raw.push([b[0], b[1]]);
        prevAxis = 'horizontal';
      } else if (Math.abs(dx) <= COORD_EPSILON) {
        raw.push([b[0], b[1]]);
        prevAxis = 'vertical';
      } else {
        const leaveAxis = chooseElbowCornerAxis(
          i,
          pairCount,
          dx,
          dy,
          prevAxis,
          el.startBinding?.axis,
          el.endBinding?.axis
        );
        if (leaveAxis === 'horizontal') {
          raw.push([b[0], a[1]], [b[0], b[1]]);
          prevAxis = 'vertical';
        } else {
          raw.push([a[0], b[1]], [b[0], b[1]]);
          prevAxis = 'horizontal';
        }
      }
    }
  }

  return simplifyOrthogonalPolyline(raw);
}

/** Return the canonical rendered polyline in local element space for drawing, hit testing, bounds, and labels. */
export function getRenderedLinearPoints(el: LinearPathElement): PointTuple[] {
  if (el.points.length === 0) return [];
  const pathType = resolveLinearPathType(el);
  if (pathType === 'elbow') {
    return computeElbowPoints(el);
  }
  if (pathType === 'curved') {
    const segments = computeCurvedCubicSegments(el.points);
    if (segments.length > 0) {
      return sampleCubicSegments(segments);
    }
  }
  return dedupeConsecutivePoints(el.points);
}

function evalCubic1D(p0: number, c1: number, c2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * c1 + 3 * mt * t * t * c2 + t * t * t * p3;
}

function cubicExtrema1D(p0: number, c1: number, c2: number, p3: number): number[] {
  const d0 = c1 - p0;
  const d1 = c2 - c1;
  const d2 = p3 - c2;
  const a = d0 - 2 * d1 + d2;
  const b = 2 * (d1 - d0);
  const c = d0;
  const out = [p0, p3];

  const pushIfInside = (t: number): void => {
    if (t > 0 && t < 1) {
      out.push(evalCubic1D(p0, c1, c2, p3, t));
    }
  };

  if (Math.abs(a) <= 1e-12) {
    if (Math.abs(b) > 1e-12) pushIfInside(-c / b);
    return out;
  }

  const disc = b * b - 4 * a * c;
  if (disc >= 0) {
    const sqrtDisc = Math.sqrt(disc);
    pushIfInside((-b + sqrtDisc) / (2 * a));
    pushIfInside((-b - sqrtDisc) / (2 * a));
  }
  return out;
}

function collectLinearLocalExtremes(el: LinearPathElement): Point[] {
  const rendered = getRenderedLinearPoints(el).map(pointFromTuple);
  const cubics = getLinearCubicSegments(el);
  if (cubics.length === 0) {
    return rendered;
  }

  const points = [...rendered];
  for (const seg of cubics) {
    const xs = cubicExtrema1D(seg.start.x, seg.c1.x, seg.c2.x, seg.end.x);
    const ys = cubicExtrema1D(seg.start.y, seg.c1.y, seg.c2.y, seg.end.y);
    for (const x of xs) {
      points.push({ x, y: seg.start.y });
    }
    for (const y of ys) {
      points.push({ x: seg.start.x, y });
    }
  }
  return points;
}

export function getLinearLocalBounds(el: LinearPathElement): Bounds {
  const pts = collectLinearLocalExtremes(el);
  return boundsFromPoints(pts);
}

/** Scene-space AABB containing the full rendered linear path (including curved bulges). */
export function getLinearPathBounds(
  el: Pick<BaseElement, 'x' | 'y' | 'width' | 'height' | 'angle'> & LinearPathElement
): Bounds {
  const angle = el.angle ?? 0;
  if (angle === 0) {
    const local = getLinearLocalBounds(el);
    return {
      x: el.x + local.x,
      y: el.y + local.y,
      width: local.width,
      height: local.height
    };
  }
  const box: Bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
  const worldPts = collectLinearLocalExtremes(el).map(pt => toWorldPoint(pt, box, angle));
  return boundsFromPoints(worldPts);
}

export function polylineTotalLength(points: readonly PointTuple[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return total;
}

function resolveUnitDirection(dx: number, dy: number): Point | null {
  const len = Math.hypot(dx, dy);
  if (len <= COORD_EPSILON) return null;
  return { x: dx / len, y: dy / len };
}

function tangentPointForDirection(tip: Point, dirIntoTip: Point): Point {
  return {
    x: tip.x - dirIntoTip.x * TANGENT_PROBE_LENGTH,
    y: tip.y - dirIntoTip.y * TANGENT_PROBE_LENGTH
  };
}

/**
 * Compute start/end tangent pairs and total rendered path length for arrowhead sizing & orientation.
 */
export function getLinearEndpointTangents(el: LinearPathElement): LinearEndpointTangents {
  const rendered = getRenderedLinearPoints(el);
  const totalLength = polylineTotalLength(rendered);
  if (rendered.length < 2 || totalLength <= COORD_EPSILON) {
    return { totalLength: 0, start: null, end: null };
  }

  const cubics = getLinearCubicSegments(el);
  const startTip = pointFromTuple(rendered[0]);
  const endTip = pointFromTuple(rendered[rendered.length - 1]);

  let startAdjacent = pointFromTuple(rendered[1]);
  let endAdjacent = pointFromTuple(rendered[rendered.length - 2]);

  if (cubics.length > 0) {
    const first = cubics[0];
    const startOutDir =
      resolveUnitDirection(first.c1.x - first.start.x, first.c1.y - first.start.y) ??
      resolveUnitDirection(first.c2.x - first.start.x, first.c2.y - first.start.y) ??
      resolveUnitDirection(first.end.x - first.start.x, first.end.y - first.start.y);
    if (startOutDir) {
      startAdjacent = tangentPointForDirection(startTip, {
        x: -startOutDir.x,
        y: -startOutDir.y
      });
    }

    const last = cubics[cubics.length - 1];
    const endInDir =
      resolveUnitDirection(last.end.x - last.c2.x, last.end.y - last.c2.y) ??
      resolveUnitDirection(last.end.x - last.c1.x, last.end.y - last.c1.y) ??
      resolveUnitDirection(last.end.x - last.start.x, last.end.y - last.start.y);
    if (endInDir) {
      endAdjacent = tangentPointForDirection(endTip, endInDir);
    }
  }

  return {
    totalLength,
    start: { tip: startTip, adjacent: startAdjacent },
    end: { tip: endTip, adjacent: endAdjacent }
  };
}

/** Compute the point at arc-length fraction `t` (0..1) along a polyline. */
export function pointAlongPolyline(points: readonly PointTuple[], t: number): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return pointFromTuple(points[0]);

  const clampedT = Math.max(0, Math.min(1, t));
  const segLengths: number[] = [];
  let totalLength = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const len = distanceBetween(pointFromTuple(points[i]), pointFromTuple(points[i + 1]));
    segLengths.push(len);
    totalLength += len;
  }

  if (totalLength === 0) return pointFromTuple(points[0]);

  const targetDist = clampedT * totalLength;
  let traversed = 0;
  for (let i = 0; i < segLengths.length; i += 1) {
    const segLen = segLengths[i];
    if (traversed + segLen >= targetDist || i === segLengths.length - 1) {
      const localT = segLen === 0 ? 0 : (targetDist - traversed) / segLen;
      return lerpPoint(pointFromTuple(points[i]), pointFromTuple(points[i + 1]), localT);
    }
    traversed += segLen;
  }

  return pointFromTuple(points[points.length - 1]);
}

export interface LinearSegmentMiddleHandle {
  segmentIndex: number;
  point: Point;
  segmentLength: number;
}

/**
 * Compute local-space segment middle handles for a linear element:
 * - `elbow`: one handle at the midpoint of every rendered orthogonal segment
 * - `curved`: one handle halfway along the sampled cubic curve of every segment
 * - `sharp`: one handle at the midpoint of every control segment
 */
export function getLinearMiddleHandlesLocal(el: LinearPathElement): LinearSegmentMiddleHandle[] {
  if (el.points.length < 2) return [];
  const pathType = resolveLinearPathType(el);

  if (pathType === 'elbow') {
    const route = computeElbowPoints(el);
    const handles: LinearSegmentMiddleHandle[] = [];
    for (let i = 0; i < route.length - 1; i += 1) {
      const a = pointFromTuple(route[i]);
      const b = pointFromTuple(route[i + 1]);
      handles.push({
        segmentIndex: i,
        point: midpoint(a, b),
        segmentLength: distanceBetween(a, b)
      });
    }
    return handles;
  }

  if (pathType === 'curved') {
    const cubics = computeCurvedCubicSegments(el.points);
    if (cubics.length > 0) {
      const handles: LinearSegmentMiddleHandle[] = [];
      let cubicIndex = 0;
      for (let i = 0; i < el.points.length - 1; i += 1) {
        const a = pointFromTuple(el.points[i]);
        const b = pointFromTuple(el.points[i + 1]);
        if (distanceBetween(a, b) <= COORD_EPSILON) {
          handles.push({ segmentIndex: i, point: a, segmentLength: 0 });
          continue;
        }
        const seg = cubics[cubicIndex];
        cubicIndex += 1;
        if (!seg) {
          handles.push({
            segmentIndex: i,
            point: midpoint(a, b),
            segmentLength: distanceBetween(a, b)
          });
          continue;
        }
        const sampled = sampleCubicSegments([seg]);
        handles.push({
          segmentIndex: i,
          point: pointAlongPolyline(sampled, 0.5),
          segmentLength: polylineTotalLength(sampled)
        });
      }
      return handles;
    }
  }

  const handles: LinearSegmentMiddleHandle[] = [];
  for (let i = 0; i < el.points.length - 1; i += 1) {
    const a = pointFromTuple(el.points[i]);
    const b = pointFromTuple(el.points[i + 1]);
    handles.push({
      segmentIndex: i,
      point: midpoint(a, b),
      segmentLength: distanceBetween(a, b)
    });
  }
  return handles;
}
