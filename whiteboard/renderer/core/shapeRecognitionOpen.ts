import {
  boundsFromPoints,
  distanceBetween,
  distanceToSegment,
  subtractPoints,
  type Point
} from './geometry';
import {
  RESAMPLE_COUNT,
  cleanZero,
  computePathLength,
  distanceToPolyline,
  dotProduct,
  getSegmentDirection,
  resampleByArcLength,
  snapEndpointAngle5Deg,
  type RecognizedShape
} from './shapeRecognitionGeometry';

const MIN_ARROW_SHAFT_PX = 24;
const MIN_ARROW_HEAD_REACH_PX = 8;
const CURVE_SAMPLE_STEPS = 32;

function detectArrow(cleanPts: readonly Point[], zoom: number): RecognizedShape | undefined {
  if (cleanPts.length < 4) return undefined;
  const bbox = boundsFromPoints(cleanPts);
  const diag = Math.hypot(bbox.width, bbox.height);
  const totalLen = computePathLength(cleanPts);
  if (diag * zoom < MIN_ARROW_SHAFT_PX) return undefined;

  const start = cleanPts[0];
  const cumLen = new Float64Array(cleanPts.length);
  for (let i = 1; i < cleanPts.length; i += 1) {
    cumLen[i] = cumLen[i - 1] + distanceBetween(cleanPts[i - 1], cleanPts[i]);
  }

  let maxFarthestDist = -1;
  let farthestIdx = -1;
  for (let i = 1; i < cleanPts.length - 1; i += 1) {
    const d = distanceBetween(start, cleanPts[i]);
    if (d > maxFarthestDist) {
      maxFarthestDist = d;
      farthestIdx = i;
    }
  }
  if (farthestIdx < 1 || farthestIdx >= cleanPts.length - 2) return undefined;

  // Use the earliest peak that reaches at least 85% of the farthest distance before turning back,
  // so retracing through the tip (`tip -> wing1 -> tip -> wing2`) does not pick the second visit.
  const mainDir = getSegmentDirection(start, cleanPts[farthestIdx]);
  let maxProj = -Infinity;
  for (let i = 1; i < cleanPts.length - 1; i += 1) {
    const proj = dotProduct(subtractPoints(cleanPts[i], start), mainDir);
    if (proj > maxProj) maxProj = proj;
  }

  let tipIdx = farthestIdx;
  let peakProj = -Infinity;
  let peakIdx = -1;
  const backtrackTrigger = Math.max(maxProj * 0.06, 5 / zoom);
  for (let i = 1; i < cleanPts.length - 1; i += 1) {
    const proj = dotProduct(subtractPoints(cleanPts[i], start), mainDir);
    if (proj > peakProj) {
      peakProj = proj;
      peakIdx = i;
    } else if (peakProj >= maxProj * 0.85 && peakProj - proj >= backtrackTrigger) {
      tipIdx = peakIdx;
      break;
    }
  }
  if (tipIdx < 1 || tipIdx >= cleanPts.length - 2) return undefined;

  const tip = cleanPts[tipIdx];
  const shaftArcLen = cumLen[tipIdx];
  const shaftLen = distanceBetween(start, tip);
  if (
    shaftLen * zoom < MIN_ARROW_SHAFT_PX ||
    shaftLen < diag * 0.55 ||
    shaftArcLen < totalLen * 0.45
  ) {
    return undefined;
  }

  // Verify the shaft is nearly straight.
  let sumSqShaft = 0;
  let maxShaftDev = 0;
  for (let i = 0; i <= tipIdx; i += 1) {
    const d = distanceToSegment(cleanPts[i], start, tip);
    if (d > maxShaftDev) maxShaftDev = d;
    sumSqShaft += d * d;
  }
  const rmsShaftDev = Math.sqrt(sumSqShaft / (tipIdx + 1));
  if (
    maxShaftDev > Math.max(shaftLen * 0.075, 8 / zoom) ||
    rmsShaftDev > Math.max(shaftLen * 0.035, 4 / zoom)
  ) {
    return undefined;
  }

  const tail = cleanPts.slice(tipIdx);
  const tailLen = computePathLength(tail);
  let headReach = 0;
  for (let i = 1; i < tail.length; i += 1) {
    const d = distanceBetween(tip, tail[i]);
    if (d > headReach) headReach = d;
  }
  if (
    headReach * zoom < MIN_ARROW_HEAD_REACH_PX ||
    headReach > shaftLen * 0.45 ||
    tailLen > shaftLen * 1.05 ||
    tailLen < headReach * 1.4
  ) {
    return undefined;
  }

  const shaftDir = getSegmentDirection(start, tip);
  const shaftPerp = { x: -shaftDir.y, y: shaftDir.x };
  let minAlong = Infinity;
  let maxAlong = -Infinity;
  let minSide = Infinity;
  let maxSide = -Infinity;
  let minSideAlong = 0;
  let maxSideAlong = 0;

  for (let i = 1; i < tail.length; i += 1) {
    const rel = subtractPoints(tail[i], tip);
    const along = dotProduct(rel, shaftDir);
    const side = dotProduct(rel, shaftPerp);
    if (along < minAlong) minAlong = along;
    if (along > maxAlong) maxAlong = along;
    if (side < minSide) {
      minSide = side;
      minSideAlong = along;
    }
    if (side > maxSide) {
      maxSide = side;
      maxSideAlong = along;
    }
  }

  const wingTol = Math.max(headReach * 0.18, 3 / zoom);
  const maxForwardOvershoot = Math.max(headReach * 0.25, 4 / zoom);
  if (
    maxAlong > maxForwardOvershoot ||
    minAlong > -Math.max(headReach * 0.35, 4 / zoom) ||
    minSide > -wingTol ||
    maxSide < wingTol
  ) {
    return undefined;
  }

  // Both sides of the V-head should sweep backward from the tip.
  if (minSideAlong > -wingTol * 0.3 || maxSideAlong > -wingTol * 0.3) {
    return undefined;
  }

  const snappedTip = snapEndpointAngle5Deg(start, tip);
  return {
    kind: 'arrow',
    points: [{ x: cleanZero(start.x), y: cleanZero(start.y) }, snappedTip],
    pathType: 'sharp'
  };
}

function detectStraightLine(
  resampled: readonly Point[],
  zoom: number
): RecognizedShape | undefined {
  const start = resampled[0];
  const end = resampled[resampled.length - 1];
  const chordLen = distanceBetween(start, end);
  if (chordLen * zoom < 16) return undefined;

  const dir = getSegmentDirection(start, end);
  const backtrackTol = Math.max(chordLen * 0.08, 8 / zoom);
  let maxProj = 0;
  let maxDev = 0;
  let sumSq = 0;

  for (const pt of resampled) {
    const proj = dotProduct(subtractPoints(pt, start), dir);
    if (proj < -backtrackTol || proj > chordLen + backtrackTol) return undefined;
    if (proj < maxProj - backtrackTol) return undefined;
    if (proj > maxProj) maxProj = proj;

    const d = distanceToSegment(pt, start, end);
    if (d > maxDev) maxDev = d;
    sumSq += d * d;
  }
  const rmsDev = Math.sqrt(sumSq / resampled.length);

  if (
    maxDev <= Math.max(chordLen * 0.038, 5 / zoom) &&
    rmsDev <= Math.max(chordLen * 0.022, 3.2 / zoom)
  ) {
    return {
      kind: 'line',
      points: [{ x: cleanZero(start.x), y: cleanZero(start.y) }, snapEndpointAngle5Deg(start, end)],
      pathType: 'sharp'
    };
  }
  return undefined;
}

function sampleQuadraticBezierThroughMid(start: Point, mid: Point, end: Point): Point[] {
  const cp: Point = {
    x: 2 * mid.x - 0.5 * (start.x + end.x),
    y: 2 * mid.y - 0.5 * (start.y + end.y)
  };
  const out: Point[] = [];
  for (let i = 0; i <= CURVE_SAMPLE_STEPS; i += 1) {
    const t = i / CURVE_SAMPLE_STEPS;
    const mt = 1 - t;
    out.push({
      x: mt * mt * start.x + 2 * mt * t * cp.x + t * t * end.x,
      y: mt * mt * start.y + 2 * mt * t * cp.y + t * t * end.y
    });
  }
  return out;
}

function measurePolylineError(
  resampled: readonly Point[],
  poly: readonly Point[]
): { rms: number; max: number } {
  let sumSq = 0;
  let max = 0;
  for (const pt of resampled) {
    const d = distanceToPolyline(pt, poly);
    if (d > max) max = d;
    sumSq += d * d;
  }
  return { rms: Math.sqrt(sumSq / resampled.length), max };
}

function measureCurveOutlineRms(
  resampled: readonly Point[],
  curveSamples: readonly Point[]
): number {
  let sumSq = 0;
  for (const s of curveSamples) {
    let minD = Infinity;
    for (const pt of resampled) {
      const d = distanceBetween(s, pt);
      if (d < minD) minD = d;
    }
    sumSq += minD * minD;
  }
  return Math.sqrt(sumSq / curveSamples.length);
}

function turnAngleBetween(a: Point, corner: Point, b: Point): number {
  const u = getSegmentDirection(a, corner);
  const v = getSegmentDirection(corner, b);
  const dot = Math.max(-1, Math.min(1, dotProduct(u, v)));
  return Math.acos(dot);
}

function detectBentLine(
  resampled: readonly Point[],
  pathLen: number,
  zoom: number
): RecognizedShape | undefined {
  const start = resampled[0];
  const end = resampled[resampled.length - 1];
  const chordLen = distanceBetween(start, end);
  if (chordLen * zoom < 16 || pathLen > chordLen * 2.1) return undefined;

  const chordDir = getSegmentDirection(start, end);
  const chordPerp = { x: -chordDir.y, y: chordDir.x };
  let minS = Infinity;
  let maxS = -Infinity;
  let peakIdx = 0;
  let maxAbsS = -1;

  for (let i = 0; i < resampled.length; i += 1) {
    const s = dotProduct(subtractPoints(resampled[i], start), chordPerp);
    if (s < minS) minS = s;
    if (s > maxS) maxS = s;
    if (Math.abs(s) > maxAbsS) {
      maxAbsS = Math.abs(s);
      peakIdx = i;
    }
  }

  // Reject S-curves and sinusoids that swing appreciably to both sides of the chord.
  const sideTol = Math.max(chordLen * 0.045, 5 / zoom);
  if (minS < -sideTol && maxS > sideTol) return undefined;

  const bendHeight = distanceToSegment(resampled[peakIdx], start, end);
  if (bendHeight < Math.max(chordLen * 0.04, 7 / zoom)) return undefined;

  const corner = resampled[peakIdx];
  const len1 = distanceBetween(start, corner);
  const len2 = distanceBetween(corner, end);
  const globalTurn = turnAngleBetween(start, corner, end);
  const sharpPoly = [start, corner, end];
  const sharpErr = measurePolylineError(resampled, sharpPoly);
  const sharpRmsNorm = sharpErr.rms / pathLen;
  const sharpMaxNorm = sharpErr.max / pathLen;
  const sharpValid =
    peakIdx > 2 &&
    peakIdx < resampled.length - 3 &&
    len1 * zoom >= 12 &&
    len2 * zoom >= 12 &&
    globalTurn >= (20 * Math.PI) / 180 &&
    globalTurn <= (165 * Math.PI) / 180 &&
    sharpRmsNorm <= 0.032 &&
    sharpMaxNorm <= Math.max(0.075, 8 / (pathLen * zoom));

  const midIdx = Math.floor(resampled.length / 2);
  const bendCandidates =
    peakIdx === midIdx ? [resampled[peakIdx]] : [resampled[peakIdx], resampled[midIdx]];
  let bestBend = bendCandidates[0];
  let bestCurveRmsNorm = Infinity;
  let bestCurveMaxNorm = Infinity;
  let bestCurveOutlineNorm = Infinity;

  for (const candBend of bendCandidates) {
    const curveSamples = sampleQuadraticBezierThroughMid(start, candBend, end);
    const curveErr = measurePolylineError(resampled, curveSamples);
    const outlineRms = measureCurveOutlineRms(resampled, curveSamples);
    const rmsNorm = curveErr.rms / pathLen;
    if (rmsNorm < bestCurveRmsNorm) {
      bestBend = candBend;
      bestCurveRmsNorm = rmsNorm;
      bestCurveMaxNorm = curveErr.max / pathLen;
      bestCurveOutlineNorm = outlineRms / pathLen;
    }
  }

  const curveValid =
    bestCurveRmsNorm <= 0.035 &&
    bestCurveMaxNorm <= Math.max(0.08, 8 / (pathLen * zoom)) &&
    bestCurveOutlineNorm <= 0.045;

  if (!sharpValid && !curveValid) return undefined;

  if (sharpValid && curveValid) {
    const window = Math.max(2, Math.floor(resampled.length * 0.12));
    const leftPt = resampled[Math.max(0, peakIdx - window)];
    const rightPt = resampled[Math.min(resampled.length - 1, peakIdx + window)];
    const localTurn = turnAngleBetween(leftPt, corner, rightPt);
    const sharpnessRatio = globalTurn > 1e-6 ? localTurn / globalTurn : 0;

    const pickSharp =
      sharpRmsNorm < bestCurveRmsNorm * 0.85 ||
      (sharpRmsNorm <= bestCurveRmsNorm && sharpnessRatio >= 0.65);
    if (pickSharp) {
      return {
        kind: 'line',
        points: [
          { x: cleanZero(start.x), y: cleanZero(start.y) },
          { x: cleanZero(corner.x), y: cleanZero(corner.y) },
          { x: cleanZero(end.x), y: cleanZero(end.y) }
        ],
        pathType: 'sharp'
      };
    }
    return {
      kind: 'line',
      points: [
        { x: cleanZero(start.x), y: cleanZero(start.y) },
        { x: cleanZero(bestBend.x), y: cleanZero(bestBend.y) },
        { x: cleanZero(end.x), y: cleanZero(end.y) }
      ],
      pathType: 'curved'
    };
  }

  if (sharpValid) {
    return {
      kind: 'line',
      points: [
        { x: cleanZero(start.x), y: cleanZero(start.y) },
        { x: cleanZero(corner.x), y: cleanZero(corner.y) },
        { x: cleanZero(end.x), y: cleanZero(end.y) }
      ],
      pathType: 'sharp'
    };
  }

  return {
    kind: 'line',
    points: [
      { x: cleanZero(start.x), y: cleanZero(start.y) },
      { x: cleanZero(bestBend.x), y: cleanZero(bestBend.y) },
      { x: cleanZero(end.x), y: cleanZero(end.y) }
    ],
    pathType: 'curved'
  };
}

/** Recognise an open stroke as `arrow`, straight `line`, bent `line` (`sharp` / `curved`), or `freehand`. */
export function recognizeOpenShape(cleanPts: readonly Point[], zoom: number): RecognizedShape {
  const arrow = detectArrow(cleanPts, zoom);
  if (arrow) return arrow;

  const resampled = resampleByArcLength(cleanPts, RESAMPLE_COUNT);
  const pathLen = computePathLength(resampled);

  const straight = detectStraightLine(resampled, zoom);
  if (straight) return straight;

  const bent = detectBentLine(resampled, pathLen, zoom);
  if (bent) return bent;

  return { kind: 'freehand' };
}
