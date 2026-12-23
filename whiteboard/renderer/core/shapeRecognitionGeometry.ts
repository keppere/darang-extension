import type { LinearPathType } from '@ext/whiteboard/shared/format';
import {
  boundsFromPoints,
  distanceBetween,
  distanceToSegment,
  subtractPoints,
  toLocalPoint,
  type Point
} from './geometry';

export type RecognizedShape =
  | {
      kind: 'rectangle' | 'ellipse' | 'diamond' | 'triangle';
      x: number;
      y: number;
      width: number;
      height: number;
      angle: number;
    }
  | {
      kind: 'line';
      points: [Point, Point] | [Point, Point, Point];
      pathType: LinearPathType;
    }
  | {
      kind: 'arrow';
      points: [Point, Point];
      pathType: LinearPathType;
    }
  | {
      kind: 'freehand';
    };

export interface OrientedBox {
  center: Point;
  width: number;
  height: number;
  angle: number;
}

export interface OutlineFitMetrics {
  score: number;
  rmsStrokeDist: number;
  rmsOutlineDist: number;
  p90StrokeDist: number;
  coverage: number;
}

export const RESAMPLE_COUNT = 64;
export const OUTLINE_SAMPLE_COUNT = 48;
export const AXIS_ALIGN_SNAP_RAD = (8 * Math.PI) / 180;
export const LINE_AXIS_SNAP_RAD = (5 * Math.PI) / 180;
export const ASPECT_EQUAL_TOLERANCE = 0.1;

const EPSILON = 1e-9;

export function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function wrapAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return cleanZero(a);
}

/** Deduplicate consecutive identical/near-identical and non-finite points. */
export function cleanStrokePoints(points: readonly Point[], minSpacing = 1e-4): Point[] {
  const cleaned: Point[] = [];
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    if (cleaned.length === 0 || distanceBetween(cleaned[cleaned.length - 1], pt) >= minSpacing) {
      cleaned.push({ x: pt.x, y: pt.y });
    }
  }
  return cleaned;
}

export function computePathLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += distanceBetween(points[i - 1], points[i]);
  }
  return total;
}

/** Resample a polyline into `count` uniformly spaced points by arc length. */
export function resampleByArcLength(points: readonly Point[], count: number): Point[] {
  if (points.length === 0) return [];
  if (points.length === 1 || count <= 1) return [{ ...points[0] }];

  const cumLen = new Float64Array(points.length);
  for (let i = 1; i < points.length; i += 1) {
    cumLen[i] = cumLen[i - 1] + distanceBetween(points[i - 1], points[i]);
  }
  const totalLen = cumLen[points.length - 1];
  if (totalLen < EPSILON) {
    return Array.from({ length: count }, () => ({ ...points[0] }));
  }

  const out: Point[] = [{ ...points[0] }];
  let segIdx = 0;
  for (let k = 1; k < count - 1; k += 1) {
    const target = (k / (count - 1)) * totalLen;
    while (segIdx < points.length - 2 && cumLen[segIdx + 1] < target) {
      segIdx += 1;
    }
    const segStart = cumLen[segIdx];
    const segEnd = cumLen[segIdx + 1];
    const span = segEnd - segStart;
    const t = span > EPSILON ? (target - segStart) / span : 0;
    const a = points[segIdx];
    const b = points[segIdx + 1];
    out.push({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t
    });
  }
  out.push({ ...points[points.length - 1] });
  return out;
}

function cross2D(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Andrew's monotone chain convex hull in counter-clockwise order. */
export function convexHull(points: readonly Point[]): Point[] {
  if (points.length <= 2) return points.map(p => ({ ...p }));
  const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  const lower: Point[] = [];
  for (const pt of sorted) {
    while (
      lower.length >= 2 &&
      cross2D(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0
    ) {
      lower.pop();
    }
    lower.push(pt);
  }

  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const pt = sorted[i];
    while (
      upper.length >= 2 &&
      cross2D(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0
    ) {
      upper.pop();
    }
    upper.push(pt);
  }

  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Project points onto orthonormal axes rotated by `angle` and return the tight box. */
export function projectPointsToBox(points: readonly Point[], angle: number): OrientedBox {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (const p of points) {
    const u = p.x * cos + p.y * sin;
    const v = -p.x * sin + p.y * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  return {
    center: {
      x: cu * cos - cv * sin,
      y: cu * sin + cv * cos
    },
    width: maxU - minU,
    height: maxV - minV,
    angle: wrapAngle(angle)
  };
}

/** Minimum-area enclosing rectangle computed from the convex hull edge orientations. */
export function computeMinAreaBox(
  hull: readonly Point[],
  fallbackPoints: readonly Point[]
): OrientedBox {
  if (hull.length < 2) {
    const b = boundsFromPoints(fallbackPoints);
    return {
      center: { x: b.x + b.width / 2, y: b.y + b.height / 2 },
      width: b.width,
      height: b.height,
      angle: 0
    };
  }

  let bestArea = Infinity;
  let bestBox: OrientedBox | undefined;

  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (Math.hypot(dx, dy) < EPSILON) continue;

    const angle = Math.atan2(dy, dx);
    const box = projectPointsToBox(hull, angle);
    const area = box.width * box.height;
    if (area < bestArea) {
      bestArea = area;
      bestBox = box;
    }
  }

  if (bestBox) return bestBox;
  const fallback = boundsFromPoints(fallbackPoints);
  return {
    center: { x: fallback.x + fallback.width / 2, y: fallback.y + fallback.height / 2 },
    width: fallback.width,
    height: fallback.height,
    angle: 0
  };
}

/** Principal orientation angle from 2D covariance eigenvectors of `points`. */
export function computePrincipalAngle(points: readonly Point[]): number {
  if (points.length === 0) return 0;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= points.length;
  my /= points.length;

  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    cxx += dx * dx;
    cyy += dy * dy;
    cxy += dx * dy;
  }

  if (Math.abs(cxy) < EPSILON && Math.abs(cxx - cyy) < EPSILON) return 0;
  return 0.5 * Math.atan2(2 * cxy, cxx - cyy);
}

/**
 * Normalize a 2-fold symmetric box (rectangle, ellipse, diamond) into `[-PI/4, PI/4]`,
 * snapping angles within 8 deg of axis-aligned to 0 and aspect ratios within 10% to 1:1.
 */
export function normalizeSymmetricBox(
  box: OrientedBox,
  pointsForRefit?: readonly Point[]
): { x: number; y: number; width: number; height: number; angle: number } {
  let angle = wrapAngle(box.angle);
  let width = box.width;
  let height = box.height;
  let center = box.center;

  while (angle > Math.PI / 2) angle -= Math.PI;
  while (angle <= -Math.PI / 2) angle += Math.PI;
  if (angle > Math.PI / 4) {
    angle -= Math.PI / 2;
    [width, height] = [height, width];
  } else if (angle < -Math.PI / 4) {
    angle += Math.PI / 2;
    [width, height] = [height, width];
  }

  if (Math.abs(angle) <= AXIS_ALIGN_SNAP_RAD) {
    angle = 0;
    if (pointsForRefit && pointsForRefit.length > 0) {
      const refit = boundsFromPoints(pointsForRefit);
      width = refit.width;
      height = refit.height;
      center = { x: refit.x + width / 2, y: refit.y + height / 2 };
    }
  }

  const maxDim = Math.max(width, height);
  if (maxDim > 0 && Math.abs(width - height) / maxDim <= ASPECT_EQUAL_TOLERANCE) {
    const side = (width + height) / 2;
    width = side;
    height = side;
  }

  return {
    x: cleanZero(center.x - width / 2),
    y: cleanZero(center.y - height / 2),
    width: cleanZero(width),
    height: cleanZero(height),
    angle: cleanZero(angle)
  };
}

export function samplePolygonOutline(vertices: readonly Point[], sampleCount: number): Point[] {
  if (vertices.length < 2) return vertices.map(v => ({ ...v }));
  const segLengths: number[] = [];
  let total = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const len = distanceBetween(vertices[i], vertices[(i + 1) % vertices.length]);
    segLengths.push(len);
    total += len;
  }
  if (total < EPSILON) return [{ ...vertices[0] }];

  const samples: Point[] = [];
  let edgeIdx = 0;
  let traversed = 0;
  for (let k = 0; k < sampleCount; k += 1) {
    const target = (k / sampleCount) * total;
    while (edgeIdx < vertices.length - 1 && traversed + segLengths[edgeIdx] < target) {
      traversed += segLengths[edgeIdx];
      edgeIdx += 1;
    }
    const len = segLengths[edgeIdx];
    const t = len > EPSILON ? (target - traversed) / len : 0;
    const a = vertices[edgeIdx];
    const b = vertices[(edgeIdx + 1) % vertices.length];
    samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return samples;
}

export function sampleEllipseOutline(width: number, height: number, sampleCount: number): Point[] {
  const rx = width / 2;
  const ry = height / 2;
  const samples: Point[] = [];
  for (let k = 0; k < sampleCount; k += 1) {
    const theta = (k / sampleCount) * Math.PI * 2;
    samples.push({
      x: rx + rx * Math.cos(theta),
      y: ry + ry * Math.sin(theta)
    });
  }
  return samples;
}

export function distanceToClosedPolygon(p: Point, vertices: readonly Point[]): number {
  let minDist = Infinity;
  for (let i = 0; i < vertices.length; i += 1) {
    const d = distanceToSegment(p, vertices[i], vertices[(i + 1) % vertices.length]);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

export function distanceToEllipseOutline(p: Point, width: number, height: number): number {
  const rx = width / 2;
  const ry = height / 2;
  if (rx <= 0 || ry <= 0) {
    return distanceToSegment(p, { x: 0, y: 0 }, { x: width, y: height });
  }
  const px = Math.abs(p.x - rx);
  const py = Math.abs(p.y - ry);
  let t = px === 0 && py === 0 ? Math.PI / 4 : Math.atan2(py * rx, px * ry);

  for (let iter = 0; iter < 6; iter += 1) {
    const cosT = Math.cos(t);
    const sinT = Math.sin(t);
    const f = (rx * rx - ry * ry) * cosT * sinT - px * rx * sinT + py * ry * cosT;
    const df = (rx * rx - ry * ry) * (cosT * cosT - sinT * sinT) - px * rx * cosT - py * ry * sinT;
    if (Math.abs(df) < 1e-12) break;
    t = Math.max(0, Math.min(Math.PI / 2, t - f / df));
  }

  return Math.hypot(px - rx * Math.cos(t), py - ry * Math.sin(t));
}

/**
 * Score a candidate shape box against scene-space resampled stroke points.
 * Combines normalized stroke-to-outline RMS/90th-percentile distance with outline coverage.
 */
export function scoreLocalOutline(
  scenePoints: readonly Point[],
  box: { x: number; y: number; width: number; height: number; angle: number },
  zoom: number,
  distanceToOutline: (localPt: Point) => number,
  outlineSamples: readonly Point[]
): OutlineFitMetrics {
  const charSize = (box.width + box.height) / 2;
  if (
    box.width < 4 / zoom ||
    box.height < 4 / zoom ||
    charSize < 8 / zoom ||
    scenePoints.length === 0 ||
    outlineSamples.length === 0
  ) {
    return {
      score: Infinity,
      rmsStrokeDist: Infinity,
      rmsOutlineDist: Infinity,
      p90StrokeDist: Infinity,
      coverage: 0
    };
  }

  const localPts = scenePoints.map(pt => toLocalPoint(pt, box, box.angle));
  const strokeDists: number[] = [];
  let sumSqStroke = 0;
  for (const pt of localPts) {
    const d = distanceToOutline(pt);
    strokeDists.push(d);
    sumSqStroke += d * d;
  }

  strokeDists.sort((a, b) => a - b);
  const p90Idx = Math.min(strokeDists.length - 1, Math.floor(strokeDists.length * 0.9));
  const rmsStrokeDist = Math.sqrt(sumSqStroke / localPts.length) / charSize;
  const p90StrokeDist = strokeDists[p90Idx] / charSize;

  const coverTol = Math.max(charSize * 0.16, 12 / zoom);
  let sumSqOutline = 0;
  let coveredCount = 0;
  for (const sample of outlineSamples) {
    let minDist = Infinity;
    for (const pt of localPts) {
      const d = distanceBetween(sample, pt);
      if (d < minDist) minDist = d;
    }
    sumSqOutline += minDist * minDist;
    if (minDist <= coverTol) coveredCount += 1;
  }

  const rmsOutlineDist = Math.sqrt(sumSqOutline / outlineSamples.length) / charSize;
  const coverage = coveredCount / outlineSamples.length;
  const score = rmsStrokeDist + 0.7 * rmsOutlineDist;

  return { score, rmsStrokeDist, rmsOutlineDist, p90StrokeDist, coverage };
}

/** Snap `end` to horizontal or vertical relative to `start` when within 5 degrees. */
export function snapEndpointAngle5Deg(start: Point, end: Point): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < EPSILON) return { ...end };

  const slopeTol = Math.tan(LINE_AXIS_SNAP_RAD);
  if (Math.abs(dy) <= Math.abs(dx) * slopeTol) {
    return { x: cleanZero(end.x), y: cleanZero(start.y) };
  }
  if (Math.abs(dx) <= Math.abs(dy) * slopeTol) {
    return { x: cleanZero(start.x), y: cleanZero(end.y) };
  }
  return { x: cleanZero(end.x), y: cleanZero(end.y) };
}

export function distanceToPolyline(p: Point, poly: readonly Point[]): number {
  if (poly.length === 0) return Infinity;
  if (poly.length === 1) return distanceBetween(p, poly[0]);
  let minDist = Infinity;
  for (let i = 0; i < poly.length - 1; i += 1) {
    const d = distanceToSegment(p, poly[i], poly[i + 1]);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

export function dotProduct(a: Point, b: Point): number {
  return a.x * b.x + a.y * b.y;
}

export function triangleDoubleArea(a: Point, b: Point, c: Point): number {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
}

export function normalizeVector(v: Point): Point {
  const len = Math.hypot(v.x, v.y);
  if (len < EPSILON) return { x: 1, y: 0 };
  return { x: v.x / len, y: v.y / len };
}

export function getSegmentDirection(from: Point, to: Point): Point {
  return normalizeVector(subtractPoints(to, from));
}
