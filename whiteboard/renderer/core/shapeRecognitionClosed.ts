import {
  boundsFromPoints,
  distanceBetween,
  midpoint,
  scalePoint,
  subtractPoints,
  type Point
} from './geometry';
import {
  ASPECT_EQUAL_TOLERANCE,
  AXIS_ALIGN_SNAP_RAD,
  OUTLINE_SAMPLE_COUNT,
  RESAMPLE_COUNT,
  cleanZero,
  computeMinAreaBox,
  computePathLength,
  computePrincipalAngle,
  convexHull,
  distanceToClosedPolygon,
  distanceToEllipseOutline,
  distanceToPolyline,
  dotProduct,
  normalizeSymmetricBox,
  projectPointsToBox,
  resampleByArcLength,
  sampleEllipseOutline,
  samplePolygonOutline,
  scoreLocalOutline,
  triangleDoubleArea,
  wrapAngle,
  type OutlineFitMetrics,
  type RecognizedShape
} from './shapeRecognitionGeometry';

type ClosedShapeKind = 'rectangle' | 'ellipse' | 'diamond' | 'triangle';

interface ClosedCandidate {
  kind: ClosedShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  metrics: OutlineFitMetrics;
}

const MIN_CLOSED_COVERAGE = 0.76;
const MAX_RMS_STROKE_DIST = 0.11;
const MAX_RMS_OUTLINE_DIST = 0.12;
const MAX_P90_STROKE_DIST = 0.18;
const MAX_COMBINED_SCORE = 0.17;
const DIAMOND_VS_RECT_MARGIN = 0.015;
const TRIANGLE_ORIENTATION_TIE_MARGIN = 0.005;

function isLoopSegmentCloseToReference(
  tailPts: readonly Point[],
  refPts: readonly Point[],
  tol: number
): boolean {
  if (tailPts.length === 0 || refPts.length < 2) return false;
  let total = 0;
  for (const pt of tailPts) {
    total += distanceToPolyline(pt, refPts);
  }
  return total / tailPts.length <= tol;
}

/**
 * Detect whether an input stroke forms a closed loop (allowing a small gap or an overshoot
 * past the start/end point). Returns the trimmed loop points if closed, else `undefined`.
 */
export function extractClosedLoopPoints(
  cleanPts: readonly Point[],
  zoom: number
): Point[] | undefined {
  if (cleanPts.length < 4) return undefined;
  const bbox = boundsFromPoints(cleanPts);
  const diag = Math.hypot(bbox.width, bbox.height);
  const pathLen = computePathLength(cleanPts);
  if (diag * zoom < 16 || pathLen < diag * 1.65) return undefined;

  const cumLen = new Float64Array(cleanPts.length);
  for (let i = 1; i < cleanPts.length; i += 1) {
    cumLen[i] = cumLen[i - 1] + distanceBetween(cleanPts[i - 1], cleanPts[i]);
  }

  const closeTol = Math.max(diag * 0.28, 22 / zoom);
  const endGap = distanceBetween(cleanPts[0], cleanPts[cleanPts.length - 1]);

  let minTailDist = Infinity;
  let bestCloseIdx = cleanPts.length - 1;
  for (let i = 1; i < cleanPts.length; i += 1) {
    if (cumLen[i] < pathLen * 0.55) continue;
    const d = distanceBetween(cleanPts[i], cleanPts[0]);
    if (d < minTailDist) {
      minTailDist = d;
      bestCloseIdx = i;
    }
  }

  if (endGap <= closeTol) {
    const loopLen = cumLen[bestCloseIdx];
    const overshootLen = pathLen - loopLen;
    if (
      bestCloseIdx < cleanPts.length - 1 &&
      minTailDist < endGap * 0.5 &&
      loopLen >= diag * 1.65 &&
      overshootLen <= loopLen * 0.35
    ) {
      const refEndIdx = Math.max(2, Math.floor(bestCloseIdx * 0.4));
      if (
        isLoopSegmentCloseToReference(
          cleanPts.slice(bestCloseIdx),
          cleanPts.slice(0, refEndIdx),
          closeTol
        )
      ) {
        return cleanPts.slice(0, bestCloseIdx + 1);
      }
    }
    return [...cleanPts];
  }

  // Handle overshoot past the start point.
  if (minTailDist <= closeTol && cumLen[bestCloseIdx] >= diag * 1.65) {
    const loopLen = cumLen[bestCloseIdx];
    const overshootLen = pathLen - loopLen;
    if (overshootLen <= loopLen * 0.35) {
      const refEndIdx = Math.max(2, Math.floor(bestCloseIdx * 0.4));
      if (
        isLoopSegmentCloseToReference(
          cleanPts.slice(bestCloseIdx),
          cleanPts.slice(0, refEndIdx),
          closeTol
        )
      ) {
        return cleanPts.slice(0, bestCloseIdx + 1);
      }
    }
  }

  // Handle lead-in before closing at the end point.
  let minHeadDist = Infinity;
  let bestStartIdx = 0;
  for (let i = 0; i < cleanPts.length - 1; i += 1) {
    if (cumLen[i] > pathLen * 0.45) break;
    const d = distanceBetween(cleanPts[i], cleanPts[cleanPts.length - 1]);
    if (d < minHeadDist) {
      minHeadDist = d;
      bestStartIdx = i;
    }
  }

  if (minHeadDist <= closeTol && pathLen - cumLen[bestStartIdx] >= diag * 1.65) {
    const loopLen = pathLen - cumLen[bestStartIdx];
    const leadLen = cumLen[bestStartIdx];
    if (leadLen <= loopLen * 0.35) {
      const refStartIdx = Math.min(
        cleanPts.length - 2,
        bestStartIdx + Math.floor((cleanPts.length - bestStartIdx) * 0.6)
      );
      if (
        isLoopSegmentCloseToReference(
          cleanPts.slice(0, bestStartIdx + 1),
          cleanPts.slice(refStartIdx),
          closeTol
        )
      ) {
        return cleanPts.slice(bestStartIdx);
      }
    }
  }

  return undefined;
}

function getDiamondVertices(width: number, height: number): [Point, Point, Point, Point] {
  return [
    { x: width / 2, y: 0 },
    { x: width, y: height / 2 },
    { x: width / 2, y: height },
    { x: 0, y: height / 2 }
  ];
}

function getRectVertices(width: number, height: number): [Point, Point, Point, Point] {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ];
}

function getTriangleVertices(width: number, height: number): [Point, Point, Point] {
  return [
    { x: width / 2, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ];
}

function scoreRectCandidate(
  resampled: readonly Point[],
  box: { x: number; y: number; width: number; height: number; angle: number },
  zoom: number
): ClosedCandidate {
  const verts = getRectVertices(box.width, box.height);
  const samples = samplePolygonOutline(verts, OUTLINE_SAMPLE_COUNT);
  const metrics = scoreLocalOutline(
    resampled,
    box,
    zoom,
    pt => distanceToClosedPolygon(pt, verts),
    samples
  );
  return { kind: 'rectangle', ...box, metrics };
}

function scoreEllipseCandidate(
  resampled: readonly Point[],
  box: { x: number; y: number; width: number; height: number; angle: number },
  zoom: number
): ClosedCandidate {
  const samples = sampleEllipseOutline(box.width, box.height, OUTLINE_SAMPLE_COUNT);
  const metrics = scoreLocalOutline(
    resampled,
    box,
    zoom,
    pt => distanceToEllipseOutline(pt, box.width, box.height),
    samples
  );
  return { kind: 'ellipse', ...box, metrics };
}

function scoreDiamondCandidate(
  resampled: readonly Point[],
  box: { x: number; y: number; width: number; height: number; angle: number },
  zoom: number
): ClosedCandidate {
  const verts = getDiamondVertices(box.width, box.height);
  const samples = samplePolygonOutline(verts, OUTLINE_SAMPLE_COUNT);
  const metrics = scoreLocalOutline(
    resampled,
    box,
    zoom,
    pt => distanceToClosedPolygon(pt, verts),
    samples
  );
  return { kind: 'diamond', ...box, metrics };
}

/** Simplify a convex hull to at most `maxVertices` by dropping minimum-area ears. */
function simplifyConvexHull(hull: readonly Point[], maxVertices = 22): Point[] {
  const pts = hull.map(p => ({ ...p }));
  while (pts.length > maxVertices) {
    let minArea = Infinity;
    let removeIdx = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const prev = pts[(i + pts.length - 1) % pts.length];
      const curr = pts[i];
      const next = pts[(i + 1) % pts.length];
      const area = triangleDoubleArea(prev, curr, next);
      if (area < minArea) {
        minArea = area;
        removeIdx = i;
      }
    }
    pts.splice(removeIdx, 1);
  }
  return pts;
}

function findMaxAreaTriangleVertices(hull: readonly Point[]): [Point, Point, Point] | undefined {
  const reduced = simplifyConvexHull(hull, 22);
  if (reduced.length < 3) return undefined;
  let bestArea = -1;
  let best: [Point, Point, Point] | undefined;

  for (let i = 0; i < reduced.length - 2; i += 1) {
    for (let j = i + 1; j < reduced.length - 1; j += 1) {
      for (let k = j + 1; k < reduced.length; k += 1) {
        const area = triangleDoubleArea(reduced[i], reduced[j], reduced[k]);
        if (area > bestArea) {
          bestArea = area;
          best = [reduced[i], reduced[j], reduced[k]];
        }
      }
    }
  }
  return best;
}

function snapTriangleAngle(angle: number): { angle: number; snapped: boolean } {
  const cardinals = [0, Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI];
  for (const cardinal of cardinals) {
    if (Math.abs(wrapAngle(angle - cardinal)) <= AXIS_ALIGN_SNAP_RAD) {
      const normalized = cardinal === -Math.PI ? Math.PI : cardinal;
      return { angle: cleanZero(normalized), snapped: true };
    }
  }
  return { angle: cleanZero(wrapAngle(angle)), snapped: false };
}

function buildTriangleCandidate(
  resampled: readonly Point[],
  apex: Point,
  baseA: Point,
  baseB: Point,
  zoom: number
): ClosedCandidate | undefined {
  const rawBaseVec = subtractPoints(baseB, baseA);
  const baseLen = Math.hypot(rawBaseVec.x, rawBaseVec.y);
  if (baseLen < 1e-6) return undefined;

  let ux = { x: rawBaseVec.x / baseLen, y: rawBaseVec.y / baseLen };
  let uy = { x: -ux.y, y: ux.x };
  // Ensure apex sits on the -uy side of the base so local (width/2, 0) points toward the apex.
  if (dotProduct(subtractPoints(apex, baseA), uy) > 0) {
    ux = { x: -ux.x, y: -ux.y };
    uy = { x: -uy.x, y: -uy.y };
  }

  const rawAngle = Math.atan2(ux.y, ux.x);
  const { angle, snapped } = snapTriangleAngle(rawAngle);

  let width = baseLen;
  const baseMid = midpoint(baseA, baseB);
  let height = -dotProduct(subtractPoints(apex, baseMid), uy);
  let center = subtractPoints(baseMid, scalePoint(uy, height / 2));

  if (snapped) {
    const projected = projectPointsToBox(resampled, angle);
    const snapUy = { x: -Math.sin(angle), y: Math.cos(angle) };
    // Keep the apex pointing in the -snapUy direction when projected onto snapped axes.
    if (dotProduct(subtractPoints(apex, projected.center), snapUy) < 0) {
      width = projected.width;
      height = projected.height;
      center = projected.center;
    }
  }

  if (width <= 0 || height <= 0) return undefined;

  const maxDim = Math.max(width, height);
  if (Math.abs(width - height) / maxDim <= ASPECT_EQUAL_TOLERANCE) {
    const side = (width + height) / 2;
    width = side;
    height = side;
  }

  const box = {
    x: cleanZero(center.x - width / 2),
    y: cleanZero(center.y - height / 2),
    width: cleanZero(width),
    height: cleanZero(height),
    angle
  };

  const verts = getTriangleVertices(box.width, box.height);
  const samples = samplePolygonOutline(verts, OUTLINE_SAMPLE_COUNT);
  const metrics = scoreLocalOutline(
    resampled,
    box,
    zoom,
    pt => distanceToClosedPolygon(pt, verts),
    samples
  );
  return { kind: 'triangle', ...box, metrics };
}

function fitBestTriangle(
  resampled: readonly Point[],
  hull: readonly Point[],
  zoom: number
): ClosedCandidate | undefined {
  const tri = findMaxAreaTriangleVertices(hull);
  if (!tri) return undefined;

  const choices: Array<[Point, Point, Point]> = [
    [tri[0], tri[1], tri[2]],
    [tri[1], tri[2], tri[0]],
    [tri[2], tri[0], tri[1]]
  ];

  let best: ClosedCandidate | undefined;
  for (const [apex, b1, b2] of choices) {
    const cand = buildTriangleCandidate(resampled, apex, b1, b2, zoom);
    if (!cand) continue;
    if (!best) {
      best = cand;
      continue;
    }
    const diff = cand.metrics.score - best.metrics.score;
    if (diff < -TRIANGLE_ORIENTATION_TIE_MARGIN) {
      best = cand;
    } else if (
      Math.abs(diff) <= TRIANGLE_ORIENTATION_TIE_MARGIN &&
      Math.abs(cand.angle) < Math.abs(best.angle)
    ) {
      best = cand;
    }
  }
  return best;
}

function isConfidentClosedFit(metrics: OutlineFitMetrics): boolean {
  return (
    metrics.coverage >= MIN_CLOSED_COVERAGE &&
    metrics.rmsStrokeDist <= MAX_RMS_STROKE_DIST &&
    metrics.rmsOutlineDist <= MAX_RMS_OUTLINE_DIST &&
    metrics.p90StrokeDist <= MAX_P90_STROKE_DIST &&
    metrics.score <= MAX_COMBINED_SCORE
  );
}

/** Fit `rectangle`, `ellipse`, `diamond` and `triangle` to a closed loop and pick the best confident match. */
export function recognizeClosedShape(loopPoints: readonly Point[], zoom: number): RecognizedShape {
  const resampled = resampleByArcLength(loopPoints, RESAMPLE_COUNT);
  const hull = convexHull(resampled);
  const minAreaBox = computeMinAreaBox(hull, resampled);
  const pcaAngle = computePrincipalAngle(resampled);
  const pcaBox = projectPointsToBox(resampled, pcaAngle);
  const axisBox = projectPointsToBox(resampled, 0);

  const rectMinArea = normalizeSymmetricBox(minAreaBox, resampled);
  const rectAxis = normalizeSymmetricBox(axisBox, resampled);
  const ellipsePca = normalizeSymmetricBox(pcaBox, resampled);
  const ellipseMin = normalizeSymmetricBox(minAreaBox, resampled);
  const diamondAxis = normalizeSymmetricBox(axisBox, resampled);
  const diamondPca = normalizeSymmetricBox(pcaBox, resampled);

  const candidates: ClosedCandidate[] = [
    scoreRectCandidate(resampled, rectMinArea, zoom),
    scoreRectCandidate(resampled, rectAxis, zoom),
    scoreEllipseCandidate(resampled, ellipsePca, zoom),
    scoreEllipseCandidate(resampled, ellipseMin, zoom),
    scoreDiamondCandidate(resampled, diamondAxis, zoom),
    scoreDiamondCandidate(resampled, diamondPca, zoom)
  ];

  const triCandidate = fitBestTriangle(resampled, hull, zoom);
  if (triCandidate) {
    candidates.push(triCandidate);
  }

  // Pick best candidate per kind first, then compare across kinds.
  const bestByKind = new Map<ClosedShapeKind, ClosedCandidate>();
  for (const cand of candidates) {
    const prev = bestByKind.get(cand.kind);
    if (!prev || cand.metrics.score < prev.metrics.score) {
      bestByKind.set(cand.kind, cand);
    }
  }

  const ordered = [...bestByKind.values()].sort((a, b) => a.metrics.score - b.metrics.score);
  if (ordered.length === 0) return { kind: 'freehand' };

  let winner = ordered[0];
  const diamondBest = bestByKind.get('diamond');
  const rectBest = bestByKind.get('rectangle');

  // A square and a 45-deg diamond share the same geometry; prefer whichever is axis-aligned,
  // or prefer rectangle when both are tilted.
  if (
    diamondBest &&
    rectBest &&
    Math.abs(diamondBest.metrics.score - rectBest.metrics.score) <= DIAMOND_VS_RECT_MARGIN &&
    (winner.kind === 'rectangle' || winner.kind === 'diamond')
  ) {
    const diamondAligned = Math.abs(diamondBest.angle) <= AXIS_ALIGN_SNAP_RAD;
    const rectAligned = Math.abs(rectBest.angle) <= AXIS_ALIGN_SNAP_RAD;
    if (diamondAligned && !rectAligned) {
      winner = diamondBest;
    } else if (rectAligned && !diamondAligned) {
      winner = rectBest;
    } else if (!diamondAligned && !rectAligned) {
      winner = rectBest;
    }
  }

  if (!isConfidentClosedFit(winner.metrics)) {
    return { kind: 'freehand' };
  }

  return {
    kind: winner.kind,
    x: winner.x,
    y: winner.y,
    width: winner.width,
    height: winner.height,
    angle: winner.angle
  };
}
