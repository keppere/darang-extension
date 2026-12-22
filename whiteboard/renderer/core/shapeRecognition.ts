import { boundsFromPoints, type Point } from './geometry';
import { extractClosedLoopPoints, recognizeClosedShape } from './shapeRecognitionClosed';
import {
  cleanStrokePoints,
  computePathLength,
  type RecognizedShape
} from './shapeRecognitionGeometry';
import { recognizeOpenShape } from './shapeRecognitionOpen';

export type { RecognizedShape } from './shapeRecognitionGeometry';

const MIN_SCREEN_DIAG_PX = 16;
const MIN_SCREEN_LENGTH_PX = 18;

/**
 * Pure, deterministic single-stroke shape recogniser.
 * Returns `rectangle | ellipse | diamond | triangle | line | arrow`, or `freehand` when
 * the stroke is too small, ambiguous, or does not meet the confidence threshold.
 */
export function recognizeShape(points: readonly Point[], zoom = 1): RecognizedShape {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const cleanPts = cleanStrokePoints(points, 1e-4);
  if (cleanPts.length < 2) return { kind: 'freehand' };

  const bbox = boundsFromPoints(cleanPts);
  const diag = Math.hypot(bbox.width, bbox.height);
  const pathLen = computePathLength(cleanPts);
  if (diag * safeZoom < MIN_SCREEN_DIAG_PX || pathLen * safeZoom < MIN_SCREEN_LENGTH_PX) {
    return { kind: 'freehand' };
  }

  const closedLoop = extractClosedLoopPoints(cleanPts, safeZoom);
  if (closedLoop) {
    return recognizeClosedShape(closedLoop, safeZoom);
  }

  return recognizeOpenShape(cleanPts, safeZoom);
}
